{
  description = "DarWwWin + NixOS (uninix shared modules)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";
    nixpkgs-unstable.url = "github:NixOS/nixpkgs/nixos-unstable";
    nuten.url = "github:mst-mkt/nuten/c042fd011511085b6ae93436f71b2d3abfd790fb";

    nix-darwin.url = "github:nix-darwin/nix-darwin/nix-darwin-26.11";
    nix-darwin.inputs.nixpkgs.follows = "nixpkgs";

    home-manager.url = "github:nix-community/home-manager/release-26.11";
    home-manager.inputs.nixpkgs.follows = "nixpkgs";

    ragenix.url = "github:yaxitech/ragenix";
    ragenix.inputs.nixpkgs.follows = "nixpkgs";

    disko.url = "github:nix-community/disko";
    disko.inputs.nixpkgs.follows = "nixpkgs";

    # Pinned (via flake.lock) so `provision` installs with a known nixos-anywhere
    # instead of refetching tip-of-tree on every run.
    nixos-anywhere.url = "github:nix-community/nixos-anywhere";
    nixos-anywhere.inputs.nixpkgs.follows = "nixpkgs";

    nix-doom-emacs-unstraightened.url = "github:marienz/nix-doom-emacs-unstraightened";
    nix-doom-emacs-unstraightened.inputs.nixpkgs.follows = "nixpkgs";

    but-nix.url = "github:data-cartel/but.nix";
    but-nix.inputs.nixpkgs.follows = "nixpkgs";

    git-hooks.url = "github:cachix/git-hooks.nix";
    git-hooks.inputs.nixpkgs.follows = "nixpkgs";

    devenv.url = "github:cachix/devenv";
    devenv.inputs = {
      nixpkgs.follows = "nixpkgs";
      git-hooks.follows = "git-hooks";
    };
  };

  outputs =
    inputs@{
      self,
      nixpkgs,
      nix-darwin,
      home-manager,
      disko,
      ...
    }:
    let
      hookSystems = [
        "aarch64-darwin"
        "x86_64-linux"
      ];
      hooks = system: {
        nixfmt.enable = true;
        nuten = {
          enable = true;
          name = "nuten";
          entry = "${inputs.nuten.packages.${system}.default}/bin/nuten format --config ${./nuten.json} --";
          files = "\\.nu(on)?$";
        };
        denofmt = {
          enable = true;
          files = "\\.md$";
          require_serial = true;
        };
        prettier = {
          enable = true;
          excludes = [ "\\.md$" ];
          settings.configPath = "${./prettier.config.mjs}";
        };
      };
      gitHooks = nixpkgs.lib.genAttrs hookSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
        in
        inputs.git-hooks.lib.${system}.run {
          src = self;
          package = pkgs.prek;
          hooks = hooks system;
        }
      );
      fjWorkflowCheck =
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
        in
        pkgs.runCommand "fj-workflow-test"
          {
            nativeBuildInputs = with pkgs; [
              nushell
              git
            ];
          }
          ''
            cp ${./nushell/fj/check.nu} check.nu
            cp ${./nushell/fj/check.test.nu} check.test.nu
            cp ${./nushell/fj/log.nu} log.nu
            cp ${./nushell/fj/routing.nu} routing.nu
            cp ${./nushell/fj/workflow.nu} workflow.nu
            cp ${./nushell/fj/workflow.test.nu} workflow.test.nu
            ${pkgs.nushell}/bin/nu check.test.nu
            ${pkgs.nushell}/bin/nu workflow.test.nu
            touch $out
          '';

      piExtensionTypecheck =
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          unstable = import inputs.nixpkgs-unstable {
            inherit system;
            config.allowUnfree = true;
          };
        in
        import ./scripts/pi-extension-typecheck.nix {
          inherit pkgs;
          piHost = import ./ai/pi/host/managed-pi.nix unstable;
        };

      piExtensions =
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          unstable = import inputs.nixpkgs-unstable {
            inherit system;
            config.allowUnfree = true;
          };
        in
        import ./scripts/pi-extensions.nix {
          inherit pkgs;
          piHost = import ./ai/pi/host/managed-pi.nix unstable;
        };

      codexSystemCryptoCheck =
        system:
        let
          pkgs = import inputs.nixpkgs-unstable { inherit system; };
          codex = pkgs.callPackage ./codex.nix { };
        in
        assert import ./scripts/codex-system-crypto.test.nix {
          inherit codex;
          inherit (pkgs)
            lib
            aws-lc
            openssl
            oniguruma
            sqlite
            zlib
            zstd
            ;
        };
        pkgs.runCommand "codex-system-crypto-test" { } ''
          touch "$out"
        '';
    in
    {

      # Local macOS
      darwinConfigurations.darwwwin = nix-darwin.lib.darwinSystem {
        specialArgs = { inherit inputs self; };
        modules = [
          inputs.ragenix.darwinModules.default
          ./common.nix
          ./darwin.nix
          home-manager.darwinModules.home-manager
          {
            home-manager.useGlobalPkgs = true;
            home-manager.backupFileExtension = ".home-manager.bak";
            home-manager.extraSpecialArgs = { inherit inputs; };
            home-manager.users."0xgleb" =
              { inputs, ... }:
              {
                imports = [
                  inputs.nix-doom-emacs-unstraightened.homeModule
                  ./home.nix
                ];
              };
          }
        ];
      };

      packages.aarch64-darwin =
        let
          pkgs = import nixpkgs {
            system = "aarch64-darwin";
            config.allowUnfree = true;
          };
        in
        {
          pi-extension-typecheck = piExtensionTypecheck "aarch64-darwin";
          pi-extensions = piExtensions "aarch64-darwin";
          pi-transcript-preview = import ./ai/pi/host/with-transcript-clocks.nix inputs.nixpkgs-unstable.legacyPackages.aarch64-darwin.pi-coding-agent;
          jf = import ./nushell/jf.nix {
            inherit pkgs;
            metagendaFj = pkgs.callPackage ./nushell/fj/portable { };
          };
        };

      packages.x86_64-linux = {
        pi-extension-typecheck = piExtensionTypecheck "x86_64-linux";
        pi-extensions = piExtensions "x86_64-linux";
      };

      checks.aarch64-darwin =
        let
          pkgs = import nixpkgs {
            system = "aarch64-darwin";
            config.allowUnfree = true;
          };
          atuinFlags =
            self.darwinConfigurations.darwwwin.config.home-manager.users."0xgleb".programs.atuin.flags;
          piExtensionPackage = nixpkgs.lib.importJSON ./ai/pi/extensions/package.json;
          piExtensionLock = nixpkgs.lib.importJSON ./ai/pi/extensions/package-lock.json;
          piTestPackage = piExtensionPackage // {
            devDependencies = {
              inherit (piExtensionPackage.devDependencies)
                "@earendil-works/pi-tui"
                "@types/node"
                typescript
                ;
            };
          };
          # Stub SDK registration only; retain the pinned TUI and compiler.
          piTestNodeModules = pkgs.importNpmLock.buildNodeModules {
            npmRoot = ./ai/pi/extensions;
            package = piTestPackage;
            packageLock = piExtensionLock // {
              packages = piExtensionLock.packages // {
                "" = piExtensionLock.packages."" // {
                  inherit (piTestPackage) devDependencies;
                };
              };
            };
            inherit (pkgs) nodejs;
            derivationArgs.npmInstallFlags = "--legacy-peer-deps";
          };
        in
        {
          git-hooks = gitHooks.aarch64-darwin;
          pi-extension-typecheck = piExtensionTypecheck "aarch64-darwin";
          pi-extensions = piExtensions "aarch64-darwin";
          codex-system-crypto = codexSystemCryptoCheck "aarch64-darwin";

          atuin-darwin =
            assert import ./scripts/atuin-darwin-checks.test.nix {
              pkgs = self.legacyPackages.aarch64-darwin;
              nushellCheck = self.checks.aarch64-darwin.nushell-config;
            };
            pkgs.runCommand "atuin-darwin-checks" { } ''
              touch "$out"
            '';

          obsidian-packaging =
            let
              obsidian = self.legacyPackages.aarch64-darwin.obsidian;
            in
            pkgs.runCommand "obsidian-packaging-test" { } ''
              test -x ${obsidian}/Applications/Obsidian.app/Contents/MacOS/Obsidian
              test -x ${obsidian}/Applications/Obsidian.app/Contents/MacOS/obsidian-cli
              test -x ${obsidian}/bin/obsidian
              test -x ${obsidian}/bin/obsidian-cli
              touch "$out"
            '';

          local-pi-consumer =
            assert import ./scripts/local-pi-consumer.test.nix;
            pkgs.runCommand "local-pi-consumer-test" { } ''
              touch "$out"
            '';

          md-sync =
            pkgs.runCommand "md-sync-test"
              {
                nativeBuildInputs = with pkgs; [
                  git
                  nushell
                  diffutils
                ];
              }
              ''
                export HOME=$(mktemp -d)
                git config --global user.email "test@test.com"
                git config --global user.name "test"

                echo "validating md-sync-daemon.nu parses..."
                cp ${./nushell/fj/md-sync-lib.nu} md-sync-lib.nu
                cp ${./nushell/fj/md-sync-daemon.nu} md-sync-daemon.nu
                # `source` fails on parse errors; `--ide-check` does not (it
                # prints diagnostics but exits 0, so it never gates the build).
                ${pkgs.nushell}/bin/nu --commands 'source md-sync-daemon.nu'
                echo "md-sync-daemon.nu parses ok"

                cp ${./nushell/fj/md-sync-lib.test.nu} md-sync-lib.test.nu
                ${pkgs.nushell}/bin/nu md-sync-lib.test.nu
                touch $out
              '';

          fj-workflow = fjWorkflowCheck "aarch64-darwin";

          fj-consumer = import ./nushell/jf-consumer.test.nix {
            inherit pkgs;
            metagendaFj = pkgs.callPackage ./nushell/fj/portable { };
          };

          fj-module =
            pkgs.runCommand "fj-module-test"
              {
                nativeBuildInputs = with pkgs; [
                  nushell
                  git
                ];
              }
              ''
                mkdir nushell
                cp -r ${./nushell/fj} nushell/fj
                cp ${./nushell/jf.nix} nushell/jf.nix
                cd nushell/fj
                ${pkgs.nushell}/bin/nu routing.test.nu
                ${pkgs.nushell}/bin/nu mod.test.nu
                touch $out
              '';

          nushell-config =
            pkgs.runCommand "nushell-config-test"
              {
                nativeBuildInputs = [
                  self.legacyPackages.aarch64-darwin.atuin
                  pkgs.nushell
                ];
              }
              ''
                export HOME=$(mktemp -d)
                mkdir -p "$HOME/.config/nushell"
                cp -r ${./nushell/fj} "$HOME/.config/nushell/fj"
                cp ${./nushell/env.src.nu} "$HOME/.config/nushell/env.src.nu"
                cp ${./nushell/config.src.nu} "$HOME/.config/nushell/config.src.nu"
                atuin init nu ${pkgs.lib.escapeShellArgs atuinFlags} > "$HOME/.config/nushell/atuin.nu"
                echo "validating nushell config sources..."
                ${pkgs.nushell}/bin/nu --commands 'source ~/.config/nushell/env.src.nu; source ~/.config/nushell/config.src.nu; source ~/.config/nushell/atuin.nu; let names = ($env.config.keybindings | get name); if (($names | uniq | length) != ($names | length)) { error make { msg: "duplicate Nushell keybinding names" } }'
                echo "nushell config sources ok"
                touch $out
              '';

          mdup =
            pkgs.runCommand "mdup-test"
              {
                nativeBuildInputs = with pkgs; [
                  deno
                  nushell
                  git
                  diffutils
                ];
              }
              ''
                export HOME=$(mktemp -d)
                git config --global user.email "test@test.com"
                git config --global user.name "test"

                echo "validating md-mdup.nu parses..."
                cp ${./nushell/fj/md-sync-lib.nu} md-sync-lib.nu
                cp ${./nushell/fj/md-lib.nu} md-lib.nu
                cp ${./nushell/fj/md-mdup.nu} md-mdup.nu
                # `source` fails on parse errors; `--ide-check` does not.
                ${pkgs.nushell}/bin/nu --commands 'source md-mdup.nu'
                echo "md-mdup.nu parses ok"

                cp ${./nushell/fj/md-lib.test.nu} md-lib.test.nu
                ${pkgs.nushell}/bin/nu md-lib.test.nu
                cp ${./nushell/fj/md-sync-lib.test.nu} md-sync-lib.test.nu
                ${pkgs.nushell}/bin/nu md-sync-lib.test.nu
                touch $out
              '';

          pi-extension-contracts =
            pkgs.runCommand "pi-extension-contracts-test"
              {
                nativeBuildInputs = with pkgs; [
                  nodejs
                  nushell
                ];
              }
              ''
                cp -r ${./ai} ai
                cp ${./home.nix} home.nix
                chmod -R u+w ai
                ln -s ${piTestNodeModules}/node_modules ai/pi/extensions/node_modules
                cp ${
                  pkgs.writeText "pi-control-plane-contracts-tsconfig.json" (
                    builtins.toJSON {
                      extends = "./tsconfig.json";
                      files = [
                        "./control-plane/job-runtime.ts"
                        "./control-plane/sqlite-job-store.ts"
                        "./control-plane/server.ts"
                        "./control-plane/usage-policy.ts"
                      ];
                      include = [ ];
                    }
                  )
                } ai/pi/extensions/tsconfig.contracts.json
                (
                  cd ai/pi/extensions
                  node_modules/.bin/tsc --project tsconfig.contracts.json
                )
                (
                  export HOME=$(mktemp -d)
                  mkdir -p "$HOME/.nix-profile/bin"
                  ln -s ${pkgs.nushell}/bin/nu "$HOME/.nix-profile/bin/nu"
                  node --test --test-name-pattern 'production preview' ai/pi/extensions/nushell-default/index.test.ts
                )
                node --test \
                  ai/test/manual-reload.test.ts \
                  ai/test/runtime-version.test.ts \
                  ai/pi/extensions/classified-workflows/core.test.ts \
                  ai/pi/extensions/classified-workflows/intent-context.test.ts \
                  ai/pi/extensions/classified-workflows/manual-reload-boundary.test.ts \
                  ai/pi/extensions/control-plane/job-runtime.test.ts \
                  ai/pi/extensions/control-plane/server.test.ts \
                  ai/pi/extensions/control-plane/sqlite-job-store.test.ts \
                  ai/pi/extensions/control-plane/usage-policy.test.ts \
                  ai/pi/extensions/control-plane/throttle-activity.test.ts \
                  ai/pi/extensions/control-plane/dashboard/dashboard.test.ts \
                  ai/pi/extensions/usage-governor/core.test.ts \
                  ai/pi/extensions/usage-governor/throttle-hud.test.ts \
                  ai/pi/extensions/remote-control/registry-role-selection.test.ts \
                  ai/pi/extensions/classified-workflows/loop.test.ts \
                  ai/pi/extensions/agent-registry/registration.test.ts \
                  ai/pi/extensions/agent-registry/outcome-events.test.ts \
                  ai/pi/extensions/agent-registry/paths.test.ts \
                  ai/pi/extensions/agent-registry/delivery.test.ts \
                  ai/pi/extensions/agent-registry/registry.test.ts \
                  ai/pi/extensions/agent-registry/presentation.test.ts \
                  ai/pi/extensions/agent-registry/listing.test.ts \
                  ai/pi/extensions/remote-control/agent-identity.test.ts \
                  ai/pi/extensions/auto-reload/index.test.ts \
                  ai/pi/extensions/auto-reload/local-failures.test.ts \
                  ai/pi/extensions/classified-workflows/workflow-completion-delivery.test.ts \
                  ai/pi/extensions/classified-workflows/workflow-events.test.ts \
                  ai/pi/extensions/disk-pressure/index.test.ts \
                  ai/pi/extensions/disk-pressure/local-failures.test.ts \
                  ai/pi/extensions/disk-pressure/core.test.ts
                touch $out
              '';

          eod-scripts =
            pkgs.runCommand "eod-scripts-test"
              {
                nativeBuildInputs = with pkgs; [ nushell ];
              }
              ''
                cp -r ${./ai/skills/eod/scripts} scripts
                cd scripts

                # `source` fails on parse errors; `--ide-check` does not. This
                # catches parse errors only -- a bare `and` starting a
                # continuation line inside a closure parses fine and fails at
                # runtime, so the behavioural gate is evidence.test.nu below.
                echo "validating collect.nu parses..."
                ${pkgs.nushell}/bin/nu --commands 'source collect.nu'
                echo "collect.nu parses ok"

                ${pkgs.nushell}/bin/nu evidence.test.nu
                ${pkgs.nushell}/bin/nu report-contract.test.nu
                touch $out
              '';
        };

      checks.x86_64-linux = {
        codex-system-crypto = codexSystemCryptoCheck "x86_64-linux";
        git-hooks = gitHooks.x86_64-linux;
        fj-workflow = fjWorkflowCheck "x86_64-linux";
        pi-extension-typecheck = piExtensionTypecheck "x86_64-linux";
      };

      devShells = nixpkgs.lib.genAttrs hookSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
        in
        {
          default = inputs.devenv.lib.mkShell {
            inherit inputs pkgs;
            modules = [
              {
                packages = [
                  pkgs.nodejs
                  pkgs.git
                ];
                git-hooks.hooks = hooks system;
                tasks."dotconfig:prek-shim" = {
                  exec = "prek install -f --hook-type pre-commit";
                  after = [ "devenv:git-hooks:install" ];
                  before = [ "devenv:enterShell" ];
                };
              }
            ];
          };
        }
      );

      formatter.aarch64-darwin = (import nixpkgs { system = "aarch64-darwin"; }).nixfmt;

      # Expose package set for convenience
      legacyPackages.aarch64-darwin = self.darwinConfigurations.darwwwin.pkgs;
    };
}
