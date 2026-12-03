packages:
packages
// {
  pi-coding-agent = packages.pi-coding-agent.overrideAttrs (previous: {
    patches = (previous.patches or [ ]) ++ [
      ./local-prompt-sources.patch
      ./local-prompt-view.patch
    ];
    postPatch = (previous.postPatch or "") + ''
      install -Dm644 ${../extensions/prompt-inspection/index.ts} packages/coding-agent/src/core/local-prompt-inspection/index.ts
      install -Dm644 ${../extensions/prompt-inspection/projection.ts} packages/coding-agent/src/core/local-prompt-inspection/projection.ts
    '';
  });
}
