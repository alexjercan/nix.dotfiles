{
  config,
  pkgs,
  lib,
  ...
}: let
  cfg = config.programs.agents;
  toolCfg = cfg.antigravityCli;
in {
  options.programs.agents.antigravityCli = {
    enable = lib.mkEnableOption "the Antigravity CLI";

    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.llm-agents.antigravity-cli;
      defaultText = lib.literalExpression "pkgs.llm-agents.antigravity-cli";
      description = "The Antigravity CLI package installed by the dotfiles.";
    };
  };

  config = lib.mkIf (cfg.enable && toolCfg.enable) {
    home.packages = [toolCfg.package];
  };
}
