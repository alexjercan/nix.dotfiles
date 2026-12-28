#!/usr/bin/env python3
"""Serve speech-to-text models over HTTP. A model loads on first use and stays loaded."""

import argparse
import base64
import ctypes
import http.client
import json
import logging
import os
import socket
import struct
import subprocess
import time
from pathlib import Path
from threading import Lock

from flask import Flask, Response, jsonify, request, send_from_directory
from swagger_ui_bundle import swagger_ui_path
from waitress import serve


LOG = logging.getLogger("speech-to-text")
MAX_UPLOAD_BYTES = 100 * 1024 * 1024
SAMPLE_RATE = 16000
MAX_AUDIO_SECONDS = 1800
SAMPLE_BYTES = ctypes.sizeof(ctypes.c_float)
# Dictation clients send a short tail when a recording stops. No word fits in
# it, and the models invent one.
MIN_SPEECH_SECONDS = 0.25
# Qwen3-ASR uses 12.5 context tokens for each second of audio. Short windows
# keep the KV cache small, because the GPU is shared with other models.
WINDOW_SECONDS = 60
# The model can repeat itself until it has no tokens left. Shorter windows
# usually stop that. Audio of this length or less is not split again.
MIN_SPLIT_SECONDS = 10
CONTEXT_TOKENS = 4096
MAX_TEXT_TOKENS = 1024


class Whisper:
    def __init__(self, library, vad_model):
        self.lib = ctypes.CDLL(library)
        context = ctypes.c_void_p
        self.lib.stt_init.argtypes = []
        self.lib.stt_init.restype = None
        self.lib.stt_open.argtypes = [ctypes.c_char_p]
        self.lib.stt_open.restype = context
        self.lib.stt_transcribe.argtypes = [
            context, ctypes.POINTER(ctypes.c_float), ctypes.c_int, ctypes.c_char_p,
        ]
        self.lib.stt_transcribe.restype = ctypes.c_int
        self.lib.whisper_full_n_segments.argtypes = [context]
        self.lib.whisper_full_n_segments.restype = ctypes.c_int
        self.lib.whisper_full_get_segment_text.argtypes = [context, ctypes.c_int]
        self.lib.whisper_full_get_segment_text.restype = ctypes.c_char_p
        self.lib.whisper_lang_id.argtypes = [ctypes.c_char_p]
        self.lib.whisper_lang_id.restype = ctypes.c_int
        self.lib.whisper_lang_str_full.argtypes = [ctypes.c_int]
        self.lib.whisper_lang_str_full.restype = ctypes.c_char_p
        self.lib.stt_vad_open.argtypes = [ctypes.c_char_p]
        self.lib.stt_vad_open.restype = context
        self.lib.stt_has_speech.argtypes = [context, ctypes.POINTER(ctypes.c_float), ctypes.c_int]
        self.lib.stt_has_speech.restype = ctypes.c_int
        self.lib.stt_init()
        self.vad = self.lib.stt_vad_open(os.fsencode(vad_model))
        if not self.vad:
            raise RuntimeError("could not load the speech detector")

    def open(self, entry):
        model = self.lib.stt_open(os.fsencode(entry["path"]))
        if not model:
            raise RuntimeError(f"could not load model {entry['id']!r}")
        return model

    def accepts_language(self, language):
        return language == "auto" or self.lib.whisper_lang_id(language.encode()) >= 0

    def language_name(self, language):
        return self.lib.whisper_lang_str_full(self.lib.whisper_lang_id(language.encode())).decode().title()

    def has_speech(self, pcm):
        samples, count = c_samples(pcm)
        if count < MIN_SPEECH_SECONDS * SAMPLE_RATE:
            return False
        result = self.lib.stt_has_speech(self.vad, samples, count)
        if result < 0:
            raise RuntimeError("speech detection failed")
        return result == 1

    def transcribe(self, model, pcm, language):
        samples, count = c_samples(pcm)
        if self.lib.stt_transcribe(model, samples, count, language.encode()) != 0:
            raise RuntimeError("Whisper inference failed")
        return b"".join(
            self.lib.whisper_full_get_segment_text(model, index)
            for index in range(self.lib.whisper_full_n_segments(model))
        ).decode("utf-8", errors="replace")


def c_samples(pcm):
    count = len(pcm) // SAMPLE_BYTES
    return (ctypes.c_float * count).from_buffer(bytearray(pcm)), count


class UnixConnection(http.client.HTTPConnection):
    def __init__(self, path, timeout):
        super().__init__("localhost", timeout=timeout)
        self.path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.path)


class LlamaModel:
    """Run one audio model in a private llama-server process."""

    def __init__(self, llama_server, entry):
        # llama-server listens on a Unix socket if the host ends in ".sock".
        self.socket = f"{entry['id']}.sock"
        Path(self.socket).unlink(missing_ok=True)
        # llama-server moves layers to the CPU to keep 1 GiB of GPU memory free.
        # That makes dictation many times slower, so keep less free.
        self.process = subprocess.Popen([
            llama_server, "--offline", "--model", entry["path"], "--mmproj", entry["mmproj"],
            "--host", self.socket, "--ctx-size", str(CONTEXT_TOKENS), "--parallel", "1",
            "--cache-ram", "0", "--predict", str(MAX_TEXT_TOKENS), "--temp", "0",
            "--fit-target", "256", "--log-verbosity", "1",
        ])
        deadline = time.monotonic() + 120
        while not self.ready():
            if self.process.poll() is not None or time.monotonic() > deadline:
                self.process.kill()
                self.process.wait()
                raise RuntimeError(f"could not load model {entry['id']!r}")
            time.sleep(0.2)

    def alive(self):
        return self.process.poll() is None

    def request(self, method, path, body=None, headers=None, timeout=120):
        connection = UnixConnection(self.socket, timeout)
        try:
            connection.request(method, path, body, headers or {})
            response = connection.getresponse()
            return response.status, response.read()
        finally:
            connection.close()

    def ready(self):
        try:
            return self.request("GET", "/health", timeout=5)[0] == 200
        except (OSError, http.client.HTTPException):
            return False

    def transcribe(self, pcm, language):
        """Return the transcript, or None if the token limit cut it off."""
        audio = base64.b64encode(wav_header(len(pcm)) + pcm).decode()
        messages = [{
            "role": "user",
            "content": [{"type": "input_audio", "input_audio": {"data": audio, "format": "wav"}}],
        }]
        if language:
            # Qwen3-ASR names the language before the transcript. To start its
            # answer with a name forces that language.
            messages.append({"role": "assistant", "content": f"language {language}<asr_text>"})
        try:
            status, data = self.request(
                "POST", "/v1/chat/completions", json.dumps({"messages": messages}),
                {"Content-Type": "application/json"},
            )
        except (OSError, http.client.HTTPException) as error:
            raise RuntimeError("llama-server did not answer") from error
        if status != 200:
            raise RuntimeError(f"llama-server returned {status}: {data[:500]!r}")
        try:
            choice = json.loads(data)["choices"][0]
            if choice["finish_reason"] == "length":
                return None
            return choice["message"]["content"].rpartition("<asr_text>")[2].strip()
        except (ValueError, LookupError, TypeError, AttributeError) as error:
            raise RuntimeError(f"llama-server sent an invalid answer: {data[:500]!r}") from error


def wav_header(size):
    return struct.pack(
        "<4sI4s4sIHHIIHH4sI", b"RIFF", 36 + size, b"WAVE", b"fmt ", 16, 3, 1,
        SAMPLE_RATE, SAMPLE_RATE * SAMPLE_BYTES, SAMPLE_BYTES, 8 * SAMPLE_BYTES, b"data", size,
    )


def split_audio(pcm, seconds):
    """Cut long audio at the quietest moment in the last quarter of each window."""
    samples = memoryview(pcm).cast("f")
    step = SAMPLE_RATE // 10
    start = 0
    size = int(seconds * SAMPLE_RATE)
    while len(samples) - start > size:
        # Leave one second or more, so that the last window is not too short for
        # the speech check.
        end = min(start + size, len(samples) - SAMPLE_RATE)
        quietest = min(
            range(start + size * 3 // 4, end, step),
            key=lambda at: sum(map(abs, samples[at:at + step])),
        )
        cut = quietest + step // 2
        yield samples[start:cut].tobytes()
        start = cut
    yield samples[start:].tobytes()


class Speech:
    def __init__(self, library, vad_model, llama_server, catalog):
        self.catalog = {entry["id"]: entry for entry in catalog}
        self.default = catalog[0]["id"]
        self.llama_server = llama_server
        self.loaded = {}
        # A model holds mutable decoder state and all models share one GPU.
        self.lock = Lock()
        self.whisper = Whisper(library, vad_model)

    def load(self, model_id):
        model = self.loaded.get(model_id)
        if isinstance(model, LlamaModel) and not model.alive():
            LOG.error("llama-server for %s stopped", model_id)
            model = None
        if model is None:
            entry = self.catalog[model_id]
            LOG.info("Loading %s from %s", model_id, entry["path"])
            if "mmproj" in entry:
                try:
                    model = LlamaModel(self.llama_server, entry)
                except OSError as error:
                    raise RuntimeError(f"could not start llama-server for {model_id!r}") from error
            else:
                model = self.whisper.open(entry)
            self.loaded[model_id] = model
        return model

    def transcribe(self, model_id, pcm, language):
        with self.lock:
            model = self.load(model_id)
            LOG.info("Transcribing %.1fs with %s", len(pcm) / SAMPLE_BYTES / SAMPLE_RATE, model_id)
            if not isinstance(model, LlamaModel):
                if not self.whisper.has_speech(pcm):
                    return ""
                return self.whisper.transcribe(model, pcm, language)
            name = None if language == "auto" else self.whisper.language_name(language)
            return self.transcribe_windows(model, pcm, name, WINDOW_SECONDS)

    def transcribe_windows(self, model, pcm, language, seconds):
        texts = []
        for window in split_audio(pcm, seconds):
            if not self.whisper.has_speech(window):
                continue
            text = model.transcribe(window, language)
            if text is None:
                duration = len(window) / SAMPLE_BYTES / SAMPLE_RATE
                if duration <= MIN_SPLIT_SECONDS:
                    raise RuntimeError("the transcript exceeds the token limit")
                text = self.transcribe_windows(model, window, language, duration / 2)
            texts.append(text)
        return " ".join(text for text in texts if text)


def create_app(speech, ffmpeg, default_language, docs):
    app = Flask(__name__, static_folder=swagger_ui_path, static_url_path="/docs/assets")
    app.config["MAX_CONTENT_LENGTH"] = MAX_UPLOAD_BYTES

    spec = json.loads((docs / "openapi.json").read_text())
    fields = spec["components"]["schemas"]["TranscriptionRequest"]["properties"]
    fields["model"].update(enum=list(speech.catalog), default=speech.default)
    fields["language"]["default"] = default_language

    @app.get("/docs", strict_slashes=False)
    def documentation():
        return send_from_directory(docs, "index.html")

    @app.get("/openapi.json")
    def openapi():
        return spec

    @app.get("/health")
    def health():
        return {"status": "ok"}

    @app.post("/inference")
    def inference():
        if request.mimetype != "multipart/form-data":
            return {"error": "expected multipart/form-data"}, 400
        model_fields = request.form.getlist("model")
        if len(model_fields) > 1 or "model" in request.files:
            return {"error": "expected one model field"}, 400
        model_id = request.form.get("model") or speech.default
        if model_id not in speech.catalog:
            return {"error": "unknown transcription model"}, 400
        audio = request.files.get("file")
        if audio is None:
            return {"error": "expected an audio file"}, 400
        language = request.form.get("language") or default_language
        if not speech.whisper.accepts_language(language):
            return {"error": "unknown transcription language"}, 400
        response_format = request.form.get("response_format", "json")
        if response_format not in {"json", "text"}:
            return {"error": "unsupported response format"}, 400

        # An inherited file descriptor keeps uploads seekable for media containers.
        try:
            pcm = subprocess.run(
                [
                    ffmpeg, "-v", "error", "-protocol_whitelist", "fd,pipe",
                    "-i", "fd:", "-map", "0:a:0", "-ac", "1",
                    "-ar", str(SAMPLE_RATE), "-t", str(MAX_AUDIO_SECONDS + 1),
                    "-f", "f32le", "pipe:1",
                ],
                stdin=audio.stream, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                timeout=60, check=True,
            ).stdout
        except subprocess.CalledProcessError:
            return {"error": "could not decode audio"}, 400
        except subprocess.TimeoutExpired:
            return {"error": "audio decoding timed out"}, 504
        if not pcm:
            return {"error": "empty audio"}, 400
        if len(pcm) > MAX_AUDIO_SECONDS * SAMPLE_RATE * SAMPLE_BYTES:
            return {"error": "audio duration exceeds 30 minutes"}, 413
        try:
            text = speech.transcribe(model_id, pcm, language)
        except RuntimeError:
            LOG.exception("Transcription failed for %s", model_id)
            return {"error": "transcription failed"}, 500
        if response_format == "text":
            return Response(text, mimetype="text/plain")
        return jsonify(text=text)

    return app


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--models", required=True, type=argparse.FileType())
    parser.add_argument("--vad-model", required=True)
    parser.add_argument("--llama-server", required=True)
    parser.add_argument("--docs", required=True, type=Path)
    parser.add_argument("--library", required=True)
    parser.add_argument("--ffmpeg", required=True)
    parser.add_argument("--host", required=True)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--language", default="auto")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO)
    with args.models as catalog:
        speech = Speech(args.library, args.vad_model, args.llama_server, json.load(catalog))
    serve(
        create_app(speech, args.ffmpeg, args.language, args.docs),
        host=args.host,
        port=args.port,
        max_request_body_size=MAX_UPLOAD_BYTES,
    )


if __name__ == "__main__":
    main()
