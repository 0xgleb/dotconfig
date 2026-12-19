{
  pkgs,
  lib,
  inputs,
  config,
  ...
}:

let
  jf = import ./nushell/jf.nix {
    inherit pkgs;
    metagendaFj = pkgs.callPackage ./nushell/fj/portable { };
  };

  skills = config.lib.file.mkOutOfStoreSymlink "${aiDir}/skills";

  globalInstructions = config.lib.file.mkOutOfStoreSymlink "${config.home.homeDirectory}/.config/GLOBAL_AGENTS.md";
  agyGlobalInstructionsPlugin = pkgs.runCommand "agy-global-instructions-plugin" { } ''
    ${lib.getExe pkgs.nodejs} ${./ai/agy/split-global-instructions.mjs} ${./GLOBAL_AGENTS.md} "$out"
  '';
  isDarwin = pkgs.stdenv.hostPlatform.isDarwin;
  aiDir = "${config.home.homeDirectory}/.config/ai";
  cursorDir = "${config.home.homeDirectory}/.cursor";
  piDir = "${config.home.homeDirectory}/.pi/agent";

  moveAnalyzer = pkgs.writeShellApplication {
    name = "move-analyzer";
    text = ''
      if ! command -v sui >/dev/null; then
        echo "move-analyzer requires a project dev shell that provides sui" >&2
        exit 127
      fi
      exec sui analyzer "$@"
    '';
  };

  moveTreeSitter = pkgs.vimPlugins.nvim-treesitter.grammarToPlugin pkgs.tree-sitter-grammars.tree-sitter-move;
  rustTreeSitter = pkgs.vimPlugins.nvim-treesitter.grammarToPlugin pkgs.tree-sitter-grammars.tree-sitter-rust;
  solidityServerExtension =
    pkgs.vscode-extensions.nomicfoundation.hardhat-solidity.overrideAttrs
      (previous: {
        postInstall = (previous.postInstall or "") + ''
          # Foundry makes source names relative; exact import remappings must agree.
          substituteInPlace "$out/share/vscode/extensions/nomicfoundation.hardhat-solidity/server/out/index.js" \
            --replace-fail \
            'const inputRemappings = basicCompilation.input.settings.remappings ?? [];' \
            'const inputRemappings = (basicCompilation.input.settings.remappings ?? []).map((remapping) => {
              const separator = remapping.indexOf("=");
              const target = remapping.slice(separator + 1);
              if (import_path12.default.isAbsolute(target) && directoryContains(this.basePath, target)) {
                return remapping.slice(0, separator + 1) + toUnixStyle(import_path12.default.relative(this.basePath, target));
              }
              return remapping;
            });'
        '';
      });

  solidityLanguageServer = pkgs.writeShellApplication {
    name = "nomicfoundation-solidity-language-server";
    runtimeInputs = [ pkgs.nodejs ];
    text = ''
      exec node ${solidityServerExtension}/share/vscode/extensions/nomicfoundation.hardhat-solidity/server/out/index.js "$@"
    '';
  };

  researchParsers = pkgs.symlinkJoin {
    name = "nvim-research-parsers";
    paths =
      (pkgs.vimPlugins.nvim-treesitter.withPlugins (grammars: [
        grammars.haskell
        grammars.markdown
        grammars.markdown_inline
      ])).dependencies;
  };

  researchMolten = pkgs.vimPlugins.molten-nvim.overrideAttrs (previous: {
    postPatch = (previous.postPatch or "") + ''
      # Imported errors already include output_type. The exporter supplies that
      # argument positionally; retaining it in extras breaks every later save.
      substituteInPlace rplugin/python3/molten/ipynb.py \
        --replace-fail 'chunk.extras = output_data' \
        'chunk.extras = {key: value for key, value in output_data.items() if key != "output_type"}'
    '';
  });

  but-unwrapped = inputs.but-nix.packages.${pkgs.stdenv.hostPlatform.system}.gitbutler-cli;
  but = pkgs.writeShellScriptBin "but" ''
    exec ${pkgs.bash}/bin/bash ${./scripts/but-linked-worktree-guard.sh} \
      ${but-unwrapped}/bin/but "$@"
  '';

  system = pkgs.stdenv.hostPlatform.system;
  unstable = import inputs.nixpkgs-unstable {
    inherit system;
    config.packageOverrides = previous: {
      pi-coding-agent = previous.pi-coding-agent.overrideAttrs (
        finalAttrs: attrs: {
          # Keep the Pi upgrade independent of the shared nixpkgs input.
          version = "1.10.0";
          src = previous.fetchFromGitHub {
            owner = "earendil-works";
            repo = "pi";
            tag = "v${finalAttrs.version}";
            hash = "sha256-ip/MzyjVi29f2MoYCYYPIN3UpeUmAElD2U7D/h5A6KE=";
          };
          npmDeps = previous.fetchNpmDeps {
            inherit (finalAttrs) src;
            name = "${finalAttrs.pname}-${finalAttrs.version}-npm-deps";
            hash = "sha256-Y9cQ9Ow4hC/nY7fxpDziEPU3BNVZXsWXYHvYQGI7X30=";
          };
          modelData = previous.fetchurl {
            url = "https://registry.npmjs.org/@earendil-works/pi-ai/-/pi-ai-${finalAttrs.version}.tgz";
            hash = "sha256-9CBEAIPUAZ6VfrqoytZ9gYc8ZmIy8Ii5vE3UrlWNfBE=";
          };
        }
      );
    };
    config.allowUnfree = true;
  };
  piWithPrivateTraces = import ./ai/pi/host/managed-pi.nix unstable;
  piExtensions = import ./scripts/pi-extensions.nix {
    inherit pkgs;
    piHost = piWithPrivateTraces;
  };
  piWithTranscriptClocks = import ./ai/pi/host/with-transcript-clocks.nix (piWithPrivateTraces);
  nuConfigDir =
    if isDarwin && !config.xdg.enable then
      "Library/Application Support/nushell"
    else
      "${config.xdg.configHome}/nushell";

  darwinFiles = {
    ".config/nushell/config.nu".source =
      config.lib.file.mkOutOfStoreSymlink "${config.home.homeDirectory}/Library/Application Support/nushell/config.nu";
    ".config/nushell/env.nu".source =
      config.lib.file.mkOutOfStoreSymlink "${config.home.homeDirectory}/Library/Application Support/nushell/env.nu";
    "Library/Application Support/com.mitchellh.ghostty/config.ghostty".source =
      ./ghostty/config.ghostty;
  };

  piExtensionNodeModules = pkgs.importNpmLock.buildNodeModules {
    npmRoot = ./ai/pi/extensions;
    inherit (pkgs) nodejs;
    derivationArgs.npmInstallFlags = "--legacy-peer-deps --omit=dev";
  };

  pieceOfPiWhisper =
    (pkgs.whisper-cpp.override {
      coreMLSupport = false;
      withSDL = false;
      llama-cpp = pkgs.llama-cpp.overrideAttrs (
        previous:
        lib.optionalAttrs (previous.version == "1.0.0") {
          # Upstream #32845 aligns the quantization snapshot with the GGUF fixture.
          patches = (previous.patches or [ ]) ++ [
            (pkgs.fetchurl {
              url = "https://github.com/ggml-org/llama.cpp/commit/a8f8294c45076538f4509754e4c79fc51a1a486b.patch";
              hash = "sha256-JeV4h8UzTGAhZmR8xJ+GBuNbwwQFiXUGq6OfjSmPZ+g=";
            })
          ];
        }
      );
    }).overrideAttrs
      (_: {
        # nixpkgs' Darwin postPatch appends an unconditional whisper.coreml
        # install target. Keep only the example installs when CoreML is disabled.
        postPatch = ''
          for target in examples/{bench,command,cli,quantize,server,stream,talk-llama}/CMakeLists.txt; do
            if ! grep -q -F 'install(' "$target"; then
              echo 'install(TARGETS ''${TARGET} RUNTIME)' >> "$target"
            fi
          done
        '';
      });

  pieceOfPiWhisperModel = pkgs.fetchurl {
    url = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin";
    hash = "sha256-Qi8a5FKt5vMKAE1+XGpDGV5EM7w3C/I/rJzFkfAaiJg=";
  };

  piBridge = pkgs.writeShellApplication {
    name = "pi-bridge";
    runtimeInputs = [ pkgs.nodejs ];
    text = ''
      exec node --experimental-strip-types \
        "$HOME/.config/ai/pi/extensions/remote-control/bridge-cli.ts" "$@"
    '';
  };

  piControlPlane = pkgs.writeTextFile {
    name = "pi-control-plane";
    destination = "/bin/pi-control-plane";
    executable = true;
    text = ''
      #!${lib.getExe pkgs.nushell}
      let source_root = ($env.HOME | path join ".config" "ai" "pi" "extensions" "control-plane")
      let state_root = ($env.XDG_STATE_HOME? | default ($env.HOME | path join ".local" "state"))
      let dashboard_root = ($state_root | path join "pi" "control-plane" "dashboard")
      let build_root = ($state_root | path join "pi" "control-plane" $"dashboard-build-($nu.pid)")
      mkdir ($build_root | path join "dashboard")
      cp ($source_root | path join "dashboard" "app.tsx") ($build_root | path join "dashboard" "app.tsx")
      cp ($source_root | path join "dashboard" "allowance-chart.ts") ($build_root | path join "dashboard" "allowance-chart.ts")
      cp ($source_root | path join "allowance-pool.ts") ($build_root | path join "allowance-pool.ts")
      cp ($source_root | path join "job-runtime.ts") ($build_root | path join "job-runtime.ts")
      cp ($source_root | path join "job-presentation.ts") ($build_root | path join "job-presentation.ts")
      cp ($source_root | path join "usage-policy.ts") ($build_root | path join "usage-policy.ts")
      cp ($source_root | path join "harness-research-protocol.ts") ($build_root | path join "harness-research-protocol.ts")
      ^${pkgs.coreutils}/bin/rm --recursive --force ($build_root | path join "node_modules")
      ^${pkgs.coreutils}/bin/ln --symbolic --no-target-directory ${piExtensionNodeModules}/node_modules ($build_root | path join "node_modules")
      (
        ^${piExtensionNodeModules}/node_modules/.bin/babel ($build_root | path join "dashboard" "app.tsx")
          --out-file ($build_root | path join "dashboard" "app.js")
          --presets=${piExtensionNodeModules}/node_modules/@babel/preset-typescript,${piExtensionNodeModules}/node_modules/babel-preset-solid
      )
      mkdir $dashboard_root
      (
        ^${lib.getExe pkgs.esbuild} ($build_root | path join "dashboard" "app.js")
          --bundle
          --format=esm
          --minify
          --outfile=($dashboard_root | path join "app.js")
          --platform=browser
      )
      cp ($source_root | path join "dashboard" "index.html") ($dashboard_root | path join "index.html")
      cp ($source_root | path join "dashboard" "app.css") ($dashboard_root | path join "app.css")
      rm --recursive --force $build_root
      $env.PI_CONTROL_PLANE_DASHBOARD_DIR = $dashboard_root
      exec ${lib.getExe pkgs.nodejs} --experimental-strip-types ($source_root | path join "main.ts")
    '';
    meta.mainProgram = "pi-control-plane";
  };

  piControlPlaneWatch = pkgs.writeTextFile {
    name = "pi-control-plane-watch";
    destination = "/bin/pi-control-plane-watch";
    executable = true;
    text = ''
      #!${lib.getExe pkgs.nushell}
      let source_root = ($env.HOME | path join ".config" "ai" "pi" "extensions" "control-plane")
      exec ${lib.getExe pkgs.watchexec} --restart --exit-on-error --shell=none --watch $source_root -- ${piControlPlane}/bin/pi-control-plane
    '';
    meta.mainProgram = "pi-control-plane-watch";
  };

  pieceOfPiTelegram = pkgs.writeShellApplication {
    name = "piece-of-pi-telegram";
    runtimeInputs = [
      pkgs.nodejs
      pieceOfPiWhisper
    ];
    text = ''
      exec node --experimental-strip-types \
        "$HOME/.config/ai/pi/extensions/remote-control/piece-of-pi.ts" "$@"
    '';
  };

in
{
  home = {
    username = "0xgleb";
    stateVersion = "24.05";

    packages =
      let
        piSolReview = pkgs.writeShellApplication {
          name = "pi-sol-review";
          runtimeInputs = [ piWithTranscriptClocks ];
          text = ''
            if [ "$#" -gt 0 ]; then
              prompt="$*"
            else
              prompt="$(cat)"
            fi
            if [[ ! "$prompt" =~ [^[:space:]] ]]; then
              echo "usage: pi-sol-review <focused read-only review task>" >&2
              exit 2
            fi
            exec env -u PI_INTERNAL_WORKFLOW_CHILD_TOKEN_LIMIT pi \
              --print \
              --no-session \
              --no-extensions \
              --extension "$HOME/.config/ai/pi/extensions/classified-workflows/index.ts" \
              --no-skills \
              --no-prompt-templates \
              --tools read,grep,find,ls \
              --model openai-codex/gpt-5.6-sol \
              --thinking high \
              "$prompt"
          '';
        };
      in
      [
        (unstable.callPackage ./codex.nix { })
      ]
      ++ [
        pkgs.ragenix
        pkgs.age
        but
        jf
        pieceOfPiTelegram
        piBridge
        piControlPlane
        piControlPlaneWatch
        piSolReview
        piWithTranscriptClocks
        pkgs.nixd
        pkgs.prek
        pkgs.prettier
        pkgs.rust-analyzer
        pkgs.typescript-language-server
      ];

    shell.enableNushellIntegration = true;
    sessionPath = lib.mkIf isDarwin [
      "$HOME/.pi/agent/bin"
      "$HOME/.nix-profile/bin"
      "/run/current-system/sw/bin"
      "/etc/profiles/per-user/${config.home.username}/bin"
      "/nix/var/nix/profiles/default/bin"
      "/opt/homebrew/bin"
      "/usr/local/bin"
    ];

    file = {
      "${nuConfigDir}/fj".source = "${jf.fjLib}/fj";
      ".pi/agent/bin/nuten".source = "${inputs.nuten.packages.${system}.default}/bin/nuten";
      ".pi/agent/nuten.json".source = ./nuten.json;
      ".agents/skills".source = skills;
      ".claude/skills".source = skills;
      ".cursor/skills".source = skills;
      ".cursor/hooks".source = config.lib.file.mkOutOfStoreSymlink "${aiDir}/cursor/hooks";
      ".cursor/hooks.json".source = config.lib.file.mkOutOfStoreSymlink "${aiDir}/cursor/hooks.json";
      ".cursor/agent-env.sh".source = config.lib.file.mkOutOfStoreSymlink "${aiDir}/cursor/agent-env.sh";
      ".claude/CLAUDE.md".source = globalInstructions;
      ".claude/CLAUDE.md".force = true;
      ".codex/AGENTS.md".source =
        config.lib.file.mkOutOfStoreSymlink "${config.home.homeDirectory}/.config/CODEX_AGENTS.md";
      ".codex/AGENTS.md".force = true;
      ".cursor/AGENTS.md".source = globalInstructions;
      ".cursor/AGENTS.md".force = true;
      ".cursor/CLAUDE.md".source = globalInstructions;
      ".cursor/CLAUDE.md".force = true;
      ".gemini/config/plugins/global-instructions".source = agyGlobalInstructionsPlugin;
      ".gemini/config/plugins/global-instructions".force = true;
      ".pi/agent/AGENTS.md".source = globalInstructions;
      ".pi/agent/AGENTS.md".force = true;
      ".config/ai/pi/workspaces/manager/.pi/settings.json".source =
        config.lib.file.mkOutOfStoreSymlink "${aiDir}/pi/manager.settings.json";
      ".pi/agent/extensions/pi-footer.json".source = ./ai/pi/footer.settings.json;
      ".pi/agent/packages/pi-footer".source = import ./ai/pi/host/pi-footer.nix { inherit pkgs; };
      ".pi/agent/bin/but".source = "${but}/bin/but";
      ".pi/agent/bin/but".force = true;
      ".pi/agent/bin/pi".source = "${piWithTranscriptClocks}/bin/pi";
      ".pi/agent/bin/pi".force = true;
      ".pi/agent/bin/pi-control-plane".source = "${piControlPlane}/bin/pi-control-plane";
      ".pi/agent/bin/pi-control-plane".force = true;
      ".pi/agent/bin/pi-control-plane-watch".source = "${piControlPlaneWatch}/bin/pi-control-plane-watch";
      ".pi/agent/bin/pi-control-plane-watch".force = true;
      ".pi/agent/models.json".text = builtins.toJSON {
        providers."openai-codex".modelOverrides = {
          "gpt-5.6-sol".maxTokens = 32000;
          "gpt-5.6-terra".maxTokens = 16000;
          "gpt-5.6-luna".maxTokens = 16000;
        };
      };
      ".pi/agent/skills".source = skills;
      ".pi/agent/keybindings.json".source =
        config.lib.file.mkOutOfStoreSymlink "${aiDir}/pi/keybindings.json";
      ".local/share/nvim/site/parser/move.so".source = "${moveTreeSitter}/parser/move.so";
      ".local/share/nvim/site/queries/move".source = "${moveTreeSitter}/queries/move";
      ".local/share/nvim/site/parser/rust.so".source = "${rustTreeSitter}/parser/rust.so";
      ".local/share/nvim/solidity-language-server".source = solidityLanguageServer;
      ".config/ai/pi/extensions/node_modules" = {
        source = "${piExtensionNodeModules}/node_modules";
        force = true;
      };
    }
    // lib.optionalAttrs isDarwin darwinFiles;

    activation = {
      nvimLazyRestore = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
        export PATH=${lib.makeBinPath [ pkgs.git ]}:$PATH
        $DRY_RUN_CMD ${config.programs.neovim.finalPackage}/bin/nvim \
          --headless "+Lazy! restore" +qa 2>/dev/null || true
      '';

      mergeCursorCliConfig = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
        cursor_config="${cursorDir}/cli-config.json"
        cursor_settings="${aiDir}/cursor.settings.json"
        if [ ! -f "$cursor_settings" ]; then
          exit 0
        fi
        if [ -f "$cursor_config" ]; then
          $DRY_RUN_CMD ${pkgs.jq}/bin/jq -s '.[0] * .[1]' "$cursor_config" "$cursor_settings" > "$cursor_config.tmp"
        else
          $DRY_RUN_CMD ${pkgs.jq}/bin/jq '. + {"version": 1}' "$cursor_settings" > "$cursor_config.tmp"
        fi
        $DRY_RUN_CMD mv "$cursor_config.tmp" "$cursor_config"
      '';

      mergePiConfig = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
        pi_settings="${piDir}/settings.json"
        managed_settings="${aiDir}/pi.settings.json"
        $DRY_RUN_CMD ${pkgs.coreutils}/bin/mkdir -p "${piDir}/packages"
        if [ ! -e "${piDir}/packages/pi-extensions" ]; then
          $DRY_RUN_CMD ${pkgs.coreutils}/bin/ln -sfn "${piExtensions}" "${piDir}/packages/pi-extensions"
        fi
        if [ -f "$pi_settings" ]; then
          $DRY_RUN_CMD ${pkgs.jq}/bin/jq -s '.[0] * .[1]' "$pi_settings" "$managed_settings" > "$pi_settings.tmp"
        else
          $DRY_RUN_CMD ${pkgs.jq}/bin/jq '.' "$managed_settings" > "$pi_settings.tmp"
        fi
        $DRY_RUN_CMD mv "$pi_settings.tmp" "$pi_settings"
      '';
    };
  };

  launchd.agents.pieceOfPiTelegram =
    lib.mkIf (isDarwin && builtins.pathExists ./secrets/metagenda-telegram-token.age)
      {
        enable = true;
        config = {
          ProgramArguments = [ "${pieceOfPiTelegram}/bin/piece-of-pi-telegram" ];
          EnvironmentVariables = {
            PIECE_OF_PI_TELEGRAM_OWNER_USERNAME = "dianov";
            PIECE_OF_PI_TELEGRAM_TOKEN_FILE = "/run/agenix/metagenda-telegram-token";
            PIECE_OF_PI_WHISPER_MODEL = "${pieceOfPiWhisperModel}";
          };
          KeepAlive = true;
          ProcessType = "Background";
          RunAtLoad = true;
          StandardErrorPath = "/tmp/piece-of-pi-telegram.err";
          StandardOutPath = "/tmp/piece-of-pi-telegram.out";
          ThrottleInterval = 5;
        };
      };

  # NOTE: this shit doesn't clean up after itself if you enable/disable it
  # services.ollama.enable = false;

  programs = {
    home-manager.enable = true;

    zellij.enable = true;
    nushell = {
      enable = true;
      loadSessionVariables = true;
      envFile.source = ./nushell/env.src.nu;
      configFile.source = ./nushell/config.src.nu;
    };

    git = {
      enable = true;
      signing.format = "openpgp";
      settings = {
        user.name = "0xgleb";
        init.defaultBranch = "master";
        push.autoSetupRemote = true;
        # Native fsmonitor queries stall for ~1s per nested repository on macOS.
        core.fsmonitor = false;
      };
    };

    difftastic = {
      enable = true;
      git.enable = true;
      git.mode = "both";
    };

    neovim = {
      enable = true;
      withRuby = false;
      withPython3 = true;
      # Home Manager clears the wrapper's packpath. Make Molten visible during
      # Nix's remote-plugin manifest generation as well as normal startup.
      extraWrapperArgs = [
        "--add-flags"
        "--cmd 'set runtimepath+=${researchMolten}'"
        "--add-flags"
        ''--cmd "lua ${config.programs.neovim.finalPackage.providerLuaRc}"''
      ];

      extraPython3Packages =
        ps: with ps; [
          jupyter-client
          cairosvg
          nbformat
          pillow
        ];

      extraPackages = with pkgs; [
        fd
        gcc
        haskell-language-server
        imagemagick
        lazygit
        lua-language-server
        luarocks
        moveAnalyzer
        nil
        ripgrep
        rust-analyzer
        solidityLanguageServer
        svelte-language-server
        typescript-language-server
      ];

      plugins = with pkgs.vimPlugins; [
        researchMolten
        image-nvim
        (nvim-treesitter.withPlugins (grammars: [
          grammars.bash
          grammars.haskell
          grammars.html
          grammars.css
          grammars.javascript
          grammars.json
          grammars.lua
          grammars.markdown
          grammars.markdown_inline
          grammars.nix
          grammars.rust
          grammars.svelte
          grammars.toml
          grammars.typescript
          grammars.yaml
        ]))
      ];

      initLua = ''
        vim.g.research_plugin_paths = {
          image = "${pkgs.vimPlugins.image-nvim}",
          molten = "${researchMolten}",
          parsers = "${researchParsers}",
        }
      ''
      + builtins.readFile ./nvim/bootstrap.lua;
    };

    # Atuin — fuzzy history search (ctrl+r) for nushell
    # TODO: replace with a better one
    atuin.enable = true;
    atuin.enableNushellIntegration = true;
    atuin.flags = [ "--disable-up-arrow" ];

    # Carapace — completions for git, docker, gh, and hundreds more
    carapace.enable = true;
    carapace.enableNushellIntegration = true;

    # Zoxide — smart directory jumping
    zoxide.enable = true;
    zoxide.enableNushellIntegration = true;
    zoxide.enableZshIntegration = true;

    # Direnv
    direnv.enable = true;
    direnv.nix-direnv.enable = true;
    direnv.config.global.hide_env_diff = true;

    # fzf.enable = true;
    # fzf.enableZshIntegration = true;

    # Doom Emacs (managed by nix-doom-emacs-unstraightened)
    doom-emacs = {
      enable = false; # isDarwin;
      doomDir = ./doom;
      emacs = if isDarwin then pkgs.emacs-macport else pkgs.emacs;
    };

    zsh =
      let
        zshCustom = pkgs.stdenv.mkDerivation {
          name = "zsh-custom";
          src = ./.;
          installPhase = ''
            mkdir -p $out/themes
            cp ./hyperzsh.zsh-theme $out/themes/
          '';
        };

      in
      {
        enable = true;
        oh-my-zsh = {
          enable = true;
          custom = "${zshCustom}";
          theme = "hyperzsh";
          plugins = [ "autojump" ];
        };

        dotDir = "${config.xdg.configHome}/.zsh";

        initContent = ''
          PROMPT='%{$fg[cyan]%}%c %{$reset_color%}➜ '
          export PATH="$PATH:/opt/homebrew/bin"
          set -o vi
          fastfetch
        '';
      };
  };
}
