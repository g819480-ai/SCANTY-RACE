# Turbo Racers

3D arcade racing game that runs in the browser (and installs to the home screen like an app).
Three.js graphics, six-racer grids, five independent AI racers, private two-player rooms, 8 cars, a garage,
and touch / tilt / keyboard controls.

## Play

1. Player A opens the site, picks a car, taps **Create room**, and uses **Copy room code**.
2. Player B opens the site, picks a car, enters the code, and taps **Join**.
3. Player A taps **Start race**. Both humans race alongside four AI opponents.
4. **Practice alone** starts one human against five AI opponents without a server connection.

Controls: keyboard W/A/S/D or arrows, Space = drift. Phone: on-screen buttons (landscape), optional tilt steering
and auto-gas in the menu (tick *Invert tilt* if it steers the wrong way on your phone).

## Run locally

    npm install
    npm start          # http://localhost:3000   (set PORT to change)

Open it in two browser tabs to test multiplayer. The project includes protocol tests with `npm test`.

## Deploy (any Node.js host, including Enzonic)

Requirements: **Node 18+** and **WebSocket support** (the game connects to `/ws` on the same host and port).

| Setting | Value |
|---|---|
| Install command | `npm install` |
| Start command | `npm start` (runs `node server.js`) |
| Port | the host's `PORT` environment variable is used automatically (default 3000) |
| Health check (optional) | `/health` |

A `Dockerfile` is included if your host deploys containers.
Serve it over **HTTPS**: phones only allow tilt sensors and "install to home screen" on secure pages, and the game
automatically uses `wss://` when the page is `https://`. If your host sits behind a proxy, make sure it forwards
WebSocket upgrades on `/ws`.

If a host only offers static hosting (no Node process), the game menu and practice mode work but online rooms will not,
because rooms need the Node server.

## Put it on GitHub

Upload everything in this folder **except `node_modules`** (the `.gitignore` already excludes it):
GitHub > New repository > Add file > Upload files (drag the files and folders in) > Commit.
Then connect the repository to your host.

## Project layout

    server.js              Express (static files) + WebSocket room server
    public/index.html      UI shell
    public/style.css
    public/js/main.js      game loop, menu/lobby, HUD, race flow
    public/js/cars.js      the 8 cars (stats + 3D models built from shapes)
    public/js/track.js     track data + 3D scenery
    public/js/physics.js   arcade car physics, barriers, car-to-car collisions
    public/js/input.js     keyboard, touch buttons, tilt
    public/js/net.js       WebSocket client + clock sync
    public/js/audio.js     engine sound and beeps (WebAudio)

## How multiplayer works

The server creates the six participant slots and owns the race clock, AI simulation, AI positions, collision resolution,
track progress, lap crossings, finish times, and race-complete state. In a two-human room, both human players share four
server-simulated AI opponents; in a one-human room, the server supplies five AI opponents. AI snapshots and combined race
state snapshots are broadcast to every connected device, so all clients render the same AI transforms and progress.

Human driving remains client-predicted for responsive keyboard and touchscreen controls. Clients send compact position and
velocity reports, but the server validates finite values, coordinates, speed, displacement, and collision corrections before
accepting them. The server computes human progress and finish state rather than trusting client-reported lap or result data.
Authoritative corrections are sent back as snapshots and are used to restore a reconnecting human's position, velocity,
progress, lap, best time, and finish status.

Room codes remain five characters from an ambiguity-resistant alphabet and are generated with a cryptographically secure
random source. Each human receives a random reconnect token. Temporary disconnects retain the player record for a grace
period; a valid token restores the same race state. If a disconnected host does not return before the grace period expires,
the remaining connected player becomes host. Explicit host departure closes the room as a controlled action.

## Cars

Eight original designs in popular body styles (pickup, sedan, coupe, hatch, SUV, supercar, muscle, wagon).
Real brand vehicles are trademarked; to use licensed models, replace the shape-built meshes in `cars.js` with glTF models.

## Ideas to extend

More tracks, AI opponents, more than 2 players (raise `MAX_PLAYERS` in `server.js` and add grid slots),
tire smoke, replays, accounts and leaderboards.
