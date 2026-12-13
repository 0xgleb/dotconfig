packages:
let
  base = packages.pi-coding-agent.overrideAttrs (previous: {
    patches = (previous.patches or [ ]) ++ [
      ./preserve-card-disclosure.patch
      ./tool-block-outcome.patch
      ./extension-prompt-disposition.patch
    ];
  });
  inspected = (import ./with-local-prompt-inspection.nix { pi-coding-agent = base; }).pi-coding-agent;
  traced = inspected.overrideAttrs (previous: {
    patches = (previous.patches or [ ]) ++ [ ./private-extension-traces.patch ];
    postPatch = (previous.postPatch or "") + ''
      install -m 644 ${./extension-diagnostics.ts} packages/coding-agent/src/modes/interactive/extension-diagnostics.ts
    '';
  });
in
import ./with-transcript-clocks.nix traced
