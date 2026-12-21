{
  config,
  lib,
  pkgs,
  ...
}: let
  cfg = config.services.whisper-cpp;
  catalog = import ./models.nix {inherit pkgs;};
  models = pkgs.writeText "whisper-models.json" (builtins.toJSON (map (id: {
      inherit id;
      path = toString catalog.${id};
    })
    cfg.models));
  python = pkgs.python3.withPackages (ps: [ps.flask ps.swagger-ui-bundle ps.waitress]);
  binding =
    pkgs.runCommandCC "whisper-binding" {
      nativeBuildInputs = [pkgs.pkg-config];
      buildInputs = [cfg.package];
    } ''
      mkdir -p "$out/lib"
      cc -shared -fPIC -Wall -Wextra $(pkg-config --cflags whisper) ${./whisper.c} \
        -o "$out/lib/libwhisper-binding.so" $(pkg-config --libs whisper)
    '';
in {
  options.services.whisper-cpp = {
    enable = lib.mkEnableOption "whisper.cpp HTTP server";

    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.whisper-cpp-vulkan;
      defaultText = lib.literalExpression "pkgs.whisper-cpp-vulkan";
      description = "Package that provides the Whisper library and its compute backend.";
    };

    models = lib.mkOption {
      type = lib.types.nonEmptyListOf (lib.types.enum (builtins.attrNames catalog));
      default = ["whisper-1"];
      description = "Whisper model IDs to load. The first is used when a request omits the model.";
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
    systemd.user.services.whisper-cpp = {
      Unit = {
        Description = "whisper.cpp HTTP server";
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
        RuntimeDirectory = "whisper-cpp";
        WorkingDirectory = "%t/whisper-cpp";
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
