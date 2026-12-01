# LIQUICE POOL for Android

## Build

The web deployment remains the existing TanStack Start/Nitro Vercel build. It
is server-rendered and does not produce a Capacitor-ready `index.html`.
Capacitor therefore uses a separate Vite client build:

```sh
npm install
npm run build:android
npm run sync:android
npm run build:android:debug
```

`build:android:debug` writes `apk/Liquice-debug.apk`. Use JDK 17 or 21 with the
Android SDK Platform 34 and Build Tools 34.0.0. Do not set `webDir` to
`.vercel/output/static`; that directory contains server-rendered assets, not a
standalone application document.

## Screen capture and overlay

On Android, select **Screen** and grant both Android's display-over-other-apps
permission and the system screen-capture prompt. Android shows a persistent
foreground-service notification while MediaProjection is active. The draggable
floating controls can hide/show the guides, minimize to a small bubble, or stop
capture. The guide view does not intercept game touches outside its small
control window.

To calibrate for a game, start Screen capture, switch to the game, then return
to LIQUICE and open **Calibrate**. The most recent game frame is held while
LIQUICE is foregrounded; adjust the four table corners and save the profile.
Switch back to the game to continue capture. Calibrations are stored locally
with the existing profile data.

MediaProjection requires user consent for every capture session. Android
secure/DRM surfaces, some game content, and vendor policies may make portions
of a screen unavailable. Capture stops when Android revokes the projection or
the user stops the service.

Frames are downsampled to at most 960 pixels on their longest edge, JPEG
encoded, and passed to the existing TypeScript vision worker. Capture delivery
is rate-limited to about 6.7 frames per second; actual device throughput and
capture-to-prediction latency vary and must be measured on-device in **Stats**.
No device benchmark is claimed by this build. The floating native guide redraws
the latest detected path smoothly between worker updates.

## Backend

The pool calibration, detection, tracking, and prediction flow runs locally;
it has no pool API or database dependency and does not need a configured
backend URL. The existing Vercel/Nitro server and its platform routes remain
unchanged for the web deployment.
