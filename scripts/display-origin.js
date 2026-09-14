#!/usr/bin/osascript -l JavaScript
// Print the top-left origin ("x,y") of the display whose size matches the arguments.
// Usage: osascript -l JavaScript scripts/display-origin.js 2560 720
ObjC.import("AppKit");
function run(argv) {
  const want = { w: Number(argv[0] ?? 2560), h: Number(argv[1] ?? 720) };
  const screens = $.NSScreen.screens;
  const main = screens.objectAtIndex(0).frame; // screens[0] is the main display, origin (0,0)
  for (let i = 0; i < screens.count; i++) {
    const f = screens.objectAtIndex(i).frame;
    if (f.size.width !== want.w || f.size.height !== want.h) continue;
    const cgY = main.size.height - (f.origin.y + f.size.height); // AppKit y-up -> CoreGraphics y-down
    return `${f.origin.x},${cgY}`;
  }
  throw new Error(`no display of size ${want.w}x${want.h} found`);
}
