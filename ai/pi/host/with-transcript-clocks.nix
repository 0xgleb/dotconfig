package:
package.overrideAttrs (previous: {
  patches = (previous.patches or [ ]) ++ [
    ./tool-start-persistence.patch
    ./tool-start-events.patch
    ./tool-start-projection.patch
    ./transcript-frame.patch
  ];
  postPatch = (previous.postPatch or "") + ''
    install -m 644 ${./transcript-frame.ts} packages/coding-agent/src/modes/interactive/transcript-frame.ts
    install -m 644 ${./transcript-clock.ts} packages/coding-agent/src/modes/interactive/transcript-clock.ts
  '';
})
