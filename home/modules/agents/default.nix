{pkgs, ...}: let
  # Every provider below reaches the same local llama-cpp router; only the
  # model catalogue differs, so Pi names the model family instead of lumping
  # unrelated families under one provider.
  llamaCpp = {
    baseUrl = "http://localhost:10302/v1";
    api = "openai-completions";
    apiKey = "local";
    compat = {
      supportsDeveloperRole = false;
      supportsReasoningEffort = false;
      maxTokensField = "max_tokens";
      thinkingTokenBudgetField = "thinking_budget_tokens";
    };
  };
in {
  imports = [./module.nix];

  services = {
    kev.enable = false;
    llama-cpp = {
      enable = true;
      host = "0.0.0.0";
      port = 10302;
      package = pkgs.llama-cpp.override {cudaSupport = true;};
      # 32K leaves KV-cache headroom on the 8 GiB GPU. The module default of
      # 128K forces this host to offload cache to CPU RAM.
      contextSize = 32768;
    };
    piper-tts-api = {
      enable = true;
      host = "0.0.0.0";
      port = 10303;
    };
    speech-to-text = {
      enable = true;
      host = "0.0.0.0";
      port = 10301;
      models = ["qwen3-asr" "whisper-1" "whisper-turbo-q8"];
      language = "en";
    };
  };

  programs.agents = {
    enable = true;
    agentsFile = toString ./AGENTS.md;

    # Projects that use Tatr provide their own issue tracker skill.
    skills.sprout = toString ../scripts/skills/sprout;

    agentBrowser.enable = true;
    antigravityCli.enable = true;
    claudeCode.enable = true;
    codex.enable = true;
    opencode.enable = true;

    pi = {
      enable = true;

      themes.gruber-darker.enable = true;
      extensions = {
        pi-ask-user.enable = true;
        pi-subagents = {
          enable = true;
          configFile = ./pi/extensions/pi-subagents/subagents.yaml;
        };
        pi-observational-memory = {
          enable = true;
          config = {
            observeAfterTokens = 10000;
            reflectAfterTokens = 20000;
            compactAfterTokens = 81000;
            compactAfterTokensMode = "calibrated";
            compactAfterTokensRatio = 0.68;
            observationsPoolMaxTokens = 20000;
            observationsPoolTargetTokens = 10000;
            agentMaxTurns = 16;
            model = {
              provider = "openai-codex";
              id = "gpt-6-luna";
              thinking = "medium";
            };
            showWorkerNotifications = true;
            passive = false;
            debugLog = false;
          };
        };
        plannotator.enable = true;
        todos.enable = true;
        pi-btw = {
          enable = true;
          settings = {
            model = "openai-codex/gpt-6-luna";
            thinkingLevel = "medium";
          };
        };

        voice-stt = {
          enable = true;
          settings = {
            keybind = "ctrl+r";
            capture = {
              type = "ffmpeg";
              ffmpegPath = "${pkgs.ffmpeg}/bin/ffmpeg";
              inputFormat = "pulse";
              input = "default";
              sampleRate = 16000;
              channels = 1;
            };
            cleanup.enabled = false;
            provider = {
              type = "openai-compatible";
              endpoint = "http://127.0.0.1:10301/inference";
              model = "qwen3-asr";
              language = "en";
              apiKeyEnv = "";
            };
            profile = "qwen3-asr";
            profiles = {
              qwen3-asr = {};
              whisper-1.provider.model = "whisper-1";
              whisper-turbo-q8.provider.model = "whisper-turbo-q8";
            };
          };
        };
      };

      settings.theme = "gruber-darker";

      # Points at the local llama-cpp server declared above. The router serves
      # every model under one --ctx-size, so each entry advertises the service
      # context rather than the model maximum.
      models = {
        providers = {
          openai-codex.modelOverrides."gpt-6.1-sol".contextWindow = 250000;
          gemma =
            llamaCpp
            // {
              models = [
                {
                  id = "gemma-4-12B-it-qat";
                  name = "Gemma 4 12B IT QAT";
                  reasoning = true;
                  input = ["text"];
                  contextWindow = 32768;
                  maxTokens = 16384;
                }
                {
                  id = "gemma-4-26B-A4B-it";
                  name = "Gemma 4 26B A4B";
                  reasoning = true;
                  input = ["text"];
                  contextWindow = 32768;
                  maxTokens = 16384;
                }
              ];
            };
          qwen =
            llamaCpp
            // {
              models = [
                {
                  id = "Qwen3.5-9B";
                  name = "Qwen3.5 9B";
                  reasoning = true;
                  input = ["text"];
                  contextWindow = 32768;
                  maxTokens = 16384;
                }
              ];
            };
        };
      };
    };
  };
}
