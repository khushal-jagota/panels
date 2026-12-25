#cloud-config
autoinstall:
  version: 1
  identity: {hostname: clean, username: tester, realname: Tester, password: "@HASH@"}
  storage: {layout: {name: direct}}
  ssh: {install-server: true, allow-pw: false, authorized-keys: ["@KEY@"]}
  updates: security
  shutdown: poweroff
  late-commands:
    - mkdir -p /target/root/.ssh /target/etc/skel/.config
    - printf '%s\n' "@KEY@" > /target/root/.ssh/authorized_keys
    - chmod 700 /target/root/.ssh && chmod 600 /target/root/.ssh/authorized_keys
    - printf yes > /target/etc/skel/.config/gnome-initial-setup-done
    - printf '[daemon]\nAutomaticLoginEnable=true\nAutomaticLogin=tester\n' > /target/etc/gdm3/custom.conf
