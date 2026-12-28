{pkgs}: {
  # An entry with an mmproj runs in llama-server. The others are whisper.cpp
  # models.
  qwen3-asr = {
    model = pkgs.fetchurl {
      name = "Qwen3-ASR-1.7B-Q8_0.gguf";
      url = "https://huggingface.co/ggml-org/Qwen3-ASR-1.7B-GGUF/resolve/3b2c29585c2180452ccb14d3b6b58127f352400d/Qwen3-ASR-1.7B-Q8_0.gguf";
      hash = "sha256-zV9c6dfJwD/0fVTX8nJuY6OeYeMAFkDF0ItuTTrtHm0=";
    };
    mmproj = pkgs.fetchurl {
      name = "mmproj-Qwen3-ASR-1.7B-Q8_0.gguf";
      url = "https://huggingface.co/ggml-org/Qwen3-ASR-1.7B-GGUF/resolve/3b2c29585c2180452ccb14d3b6b58127f352400d/mmproj-Qwen3-ASR-1.7B-Q8_0.gguf";
      hash = "sha256-JOr5qW+pT+Nu0MHeaNRMzNs/IinuYU5bG1urlRvDeIM=";
    };
  };
  whisper-1 = pkgs.fetchurl {
    name = "ggml-large-v3-turbo-q5_0.bin";
    url = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin";
    hash = "sha256-OUIhcJzVrR9AxG5gMcphvOiJMebgiMGIKUxtWlX/p+I=";
  };
  whisper-turbo-q8 = pkgs.fetchurl {
    name = "ggml-large-v3-turbo-q8_0.bin";
    url = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q8_0.bin";
    hash = "sha256-MX62nBFnPJ3h4fDUWbJTmZgE7HGsTCPBfs9fviTiWaE=";
  };
}
