{...}: {
  boot.loader.systemd-boot = {
    enable = true;
    configurationLimit = 10;
  };
  boot.loader.efi.canTouchEfiVariables = true;
  boot.tmp.cleanOnBoot = true;

  # The defaults let several GiB of unwritten data pile up in RAM. The SSD has no
  # DRAM, so flushing that much at once can stall other programs.
  boot.kernel.sysctl = {
    "vm.dirty_background_bytes" = 64 * 1024 * 1024;
    "vm.dirty_bytes" = 256 * 1024 * 1024;
  };

  hardware.block.scheduler."nvme[0-9]*" = "kyber";
}
