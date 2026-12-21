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
