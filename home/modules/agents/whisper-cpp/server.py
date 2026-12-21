#!/usr/bin/env python3
"""Serve a catalog of resident whisper.cpp models over HTTP."""

import argparse
import ctypes
import json
import logging
import os
import subprocess
from pathlib import Path
from threading import Lock

from flask import Flask, Response, jsonify, request, send_from_directory
from swagger_ui_bundle import swagger_ui_path
from waitress import serve


LOG = logging.getLogger("whisper")
MAX_UPLOAD_BYTES = 100 * 1024 * 1024
SAMPLE_RATE = 16000
MAX_AUDIO_SECONDS = 1800


class Whisper:
    def __init__(self, library, catalog):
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
        # A context holds mutable decoder state and both models share one GPU.
        self.lock = Lock()
        self.models = {}
        self.lib.stt_init()
        for entry in catalog:
            model_id = entry["id"]
            if model_id in self.models:
                raise ValueError(f"duplicate model ID {model_id!r}")
            LOG.info("Loading %s from %s", model_id, entry["path"])
            model = self.lib.stt_open(os.fsencode(entry["path"]))
            if not model:
                raise RuntimeError(f"could not load model {model_id!r}")
            self.models[model_id] = model
        self.default = next(iter(self.models))

    def accepts_language(self, language):
        return language == "auto" or self.lib.whisper_lang_id(language.encode()) >= 0

    def transcribe(self, model_id, pcm, language):
        count = len(pcm) // ctypes.sizeof(ctypes.c_float)
        samples = (ctypes.c_float * count).from_buffer(bytearray(pcm))
        model = self.models[model_id]
        with self.lock:
            LOG.info("Transcribing %.1fs with %s", count / SAMPLE_RATE, model_id)
            if self.lib.stt_transcribe(model, samples, count, language.encode()) != 0:
                raise RuntimeError("Whisper inference failed")
            return b"".join(
                self.lib.whisper_full_get_segment_text(model, index)
                for index in range(self.lib.whisper_full_n_segments(model))
            ).decode("utf-8", errors="replace")


def create_app(whisper, ffmpeg, default_language, docs):
    app = Flask(__name__, static_folder=swagger_ui_path, static_url_path="/docs/assets")
    app.config["MAX_CONTENT_LENGTH"] = MAX_UPLOAD_BYTES

    spec = json.loads((docs / "openapi.json").read_text())
    fields = spec["components"]["schemas"]["TranscriptionRequest"]["properties"]
    fields["model"].update(enum=list(whisper.models), default=whisper.default)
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
        model_id = request.form.get("model") or whisper.default
        if model_id not in whisper.models:
            return {"error": "unknown transcription model"}, 400
        audio = request.files.get("file")
        if audio is None:
            return {"error": "expected an audio file"}, 400
        language = request.form.get("language") or default_language
        if not whisper.accepts_language(language):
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
        if len(pcm) > MAX_AUDIO_SECONDS * SAMPLE_RATE * ctypes.sizeof(ctypes.c_float):
            return {"error": "audio duration exceeds 30 minutes"}, 413
        try:
            text = whisper.transcribe(model_id, pcm, language)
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
    parser.add_argument("--docs", required=True, type=Path)
    parser.add_argument("--library", required=True)
    parser.add_argument("--ffmpeg", required=True)
    parser.add_argument("--host", required=True)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--language", default="auto")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO)
    with args.models as catalog:
        whisper = Whisper(args.library, json.load(catalog))
    serve(
        create_app(whisper, args.ffmpeg, args.language, args.docs),
        host=args.host,
        port=args.port,
        max_request_body_size=MAX_UPLOAD_BYTES,
    )


if __name__ == "__main__":
    main()
