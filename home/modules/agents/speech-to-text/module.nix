{
  config,
  lib,
  pkgs,
  ...
}: let
  cfg = config.services.speech-to-text;
  catalog = import ./models.nix {inherit pkgs;};
  models = pkgs.writeText "speech-models.json" (builtins.toJSON (map (id: let
    entry = catalog.${id};
  in
    {inherit id;}
    // (
      if entry ? mmproj
      then {
        path = toString entry.model;
        mmproj = toString entry.mmproj;
      }
      else {path = toString entry;}
    ))
  cfg.models));
  # Speech models invent text for silence, so the server skips audio without
  # speech.
  vadModel = pkgs.fetchurl {
    name = "ggml-silero-v6.2.0.bin";
    url = "https://huggingface.co/ggml-org/whisper-vad/resolve/9ffd54a1e1ee413ddf265af9913beaf518d1639b/ggml-silero-v6.2.0.bin";
    hash = "sha256-KqJpt4XutTqCmDogUB3ffB2cSOM6tjpBORrGyff7aYc=";
  };
  python = pkgs.python3.withPackages (ps: [ps.flask ps.swagger-ui-bundle ps.waitress]);
  binding =
    pkgs.runCommandCC "whisper-binding" {
      nativeBuildInputs = [pkgs.pkg-config];
      buildInputs = [cfg.whisperPackage];
    } ''
      mkdir -p "$out/lib"
      cc -shared -fPIC -Wall -Wextra $(pkg-config --cflags whisper) ${./whisper.c} \
        -o "$out/lib/libwhisper-binding.so" $(pkg-config --libs whisper)
    '';
in {
  options.services.speech-to-text = {
    enable = lib.mkEnableOption "speech-to-text HTTP server";

    whisperPackage = lib.mkOption {
      type = lib.types.package;
      default = pkgs.whisper-cpp-vulkan;
      defaultText = lib.literalExpression "pkgs.whisper-cpp-vulkan";
      description = "Package that provides the Whisper library and its compute backend.";
    };

    llamaPackage = lib.mkOption {
      type = lib.types.package;
      default = config.services.llama-cpp.package;
      defaultText = lib.literalExpression "config.services.llama-cpp.package";
      description = "Package that provides llama-server for the models that whisper.cpp cannot run.";
    };

    models = lib.mkOption {
      type = lib.types.nonEmptyListOf (lib.types.enum (builtins.attrNames catalog));
      default = ["whisper-1"];
      description = "Speech model IDs to serve. Each model loads on its first request and stays loaded. The first is used when a request omits the model.";
    };

    host = lib.mkOption {
      type = lib.types.str;
      default = "127.0.0.1";
      description = "HTTP bind address.";
    };

    port = lib.mkOption {
      type = lib.types.port;
      default = 10301;
      description = "HTTP port.";
    };

    language = lib.mkOption {
      type = lib.types.str;
      default = "auto";
      description = "Default transcription language.";
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = lib.allUnique cfg.models;
        message = "services.speech-to-text.models has a duplicate model ID";
      }
    ];

    systemd.user.services.speech-to-text = {
      Unit = {
        Description = "Speech-to-text HTTP server";
        StartLimitIntervalSec = 60;
        StartLimitBurst = 3;
      };
      Service = {
        Type = "simple";
        ExecStart = lib.escapeShellArgs [
          (lib.getExe python)
          "-u"
          "${./server.py}"
          "--models"
          (toString models)
          "--vad-model"
          (toString vadModel)
          "--llama-server"
          (lib.getExe' cfg.llamaPackage "llama-server")
          "--docs"
          "${./docs}"
          "--library"
          "${binding}/lib/libwhisper-binding.so"
          "--ffmpeg"
          (lib.getExe' pkgs.ffmpeg-headless "ffmpeg")
          "--host"
          cfg.host
          "--port"
          (toString cfg.port)
          "--language"
          cfg.language
        ];
        Restart = "on-failure";
        RestartSec = 5;
        RuntimeDirectory = "speech-to-text";
        WorkingDirectory = "%t/speech-to-text";
        NoNewPrivileges = true;
        PrivateTmp = true;
        ProtectSystem = "strict";
        ProtectHome = "tmpfs";
        UMask = "0077";
        TimeoutStopSec = 10;
      };
      Install.WantedBy = ["default.target"];
    };
  };
}
