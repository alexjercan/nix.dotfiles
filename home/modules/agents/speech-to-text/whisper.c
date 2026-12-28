#include <ggml-backend.h>
#include <whisper.h>

void stt_init(void) {
    ggml_backend_load_all();
}

struct whisper_context *stt_open(const char *path) {
    struct whisper_context_params params = whisper_context_default_params();
    params.flash_attn = true;
    return whisper_init_from_file_with_params(path, params);
}

int stt_transcribe(struct whisper_context *ctx, const float *samples, int count,
                   const char *language) {
    struct whisper_full_params params = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
    params.language = language;
    params.n_threads = 4;
    params.no_context = true;
    params.print_progress = false;
    params.print_realtime = false;
    params.print_timestamps = false;
    params.greedy.best_of = 2;
    return whisper_full(ctx, params, samples, count);
}

struct whisper_vad_context *stt_vad_open(const char *path) {
    return whisper_vad_init_from_file_with_params(path, whisper_vad_default_context_params());
}

// Returns 1 if the audio has speech, 0 if not, and -1 after an error.
int stt_has_speech(struct whisper_vad_context *vad, const float *samples, int count) {
    if (!whisper_vad_detect_speech(vad, samples, count)) {
        return -1;
    }
    // One frame is 32 ms. A short word has some frames above the threshold,
    // but a click usually has only one.
    const float *probs = whisper_vad_probs(vad);
    int frames = 0;
    for (int i = 0; i < whisper_vad_n_probs(vad); i++) {
        frames += probs[i] >= 0.5f;
    }
    return frames >= 3;
}
