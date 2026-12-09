{
  config,
  lib,
  pkgs,
  ...
}: let
  cfg = config.programs.agents.pi.extensions;
in {
  options.programs.agents.pi.extensions.todo-delegation = {
    enable = lib.mkOption {
      type = lib.types.bool;
      default = cfg.todos.enable && cfg.pi-subagents.enable;
      description = "Guide Pi when delegating work from the session todo queue.";
    };

    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.runCommand "pi-todo-delegation" {} ''
        mkdir -p "$out/extensions"
        cp ${./guidance.ts} "$out/extensions/guidance.ts"
      '';
      description = "Prompt-only integration for session todos and subagents.";
    };
  };
}
