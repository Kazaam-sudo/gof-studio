GOF Studio Localhost Package

Files:
- install-studio.sh / install-studio.bat: install all dependencies and build the Studio package
- run-studio.sh / run-studio.bat: start the localhost Studio server
- stop-studio.sh / stop-studio.bat: stop the localhost Studio server
- client/src/StudioPage.tsx: standalone Studio page code

Setup:
1. Freepik key is entered inside the app UI.
2. AI Assistant needs CEREBRAS_* env values only if you decide to wire them manually later.

Run:
- macOS/Linux: bash install-studio.sh && bash run-studio.sh
- Windows: install-studio.bat then run-studio.bat

The app runs at http://localhost:3000
