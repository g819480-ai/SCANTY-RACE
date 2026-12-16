# SCANTY RACE existing-project audit

**Repository audited:** `https://github.com/g819480-ai/SCANTY-RACE.git`  
**Audited revision:** `f631587 Upload Turbo Racers web project`  
**Audit scope:** Existing code only. No implementation changes were made.

## Finding in one sentence

SCANTY RACE is a working browser-based Three.js arcade racing prototype for one local player or two networked human players, but it currently has no AI racers, no six-position race model, no power-ups, and no server-authoritative race state.

## Technology stack and project structure

The project is a small Node.js application.

- **Runtime:** Node.js 18 or newer.
- **HTTP server:** Express 4.
- **Real-time transport:** `ws` WebSocket server on `/ws`.
- **Client renderer:** Three.js 0.170 loaded from the server through an import map.
- **Client architecture:** Native browser ES modules. There is no React, bundler, TypeScript layer, or game framework beyond Three.js.
- **Persistence:** `localStorage` stores the selected car. There is no account, cloud save, or database.
- **Installability:** A web manifest and network-first service worker provide an installable shell. WebSocket multiplayer still requires the live server.
- **Deployment:** A Node process serves `public/` and the Three.js module. The included Dockerfile is intended for a Node host.

The main files are:

| File | Responsibility |
|---|---|
| `server.js` | Express static server, room allocation, WebSocket messages, heartbeat, two-player limit |
| `public/index.html` | Menu, lobby, garage, HUD, touch controls, results, settings markup |
| `public/js/main.js` | Three.js scene, race lifecycle, local simulation, remote interpolation, HUD, menu flow |
| `public/js/cars.js` | Eight procedural car definitions and shape-built meshes |
| `public/js/track.js` | One generated closed track, track queries, road, barriers, scenery, start gantry |
| `public/js/physics.js` | Arcade acceleration, braking, steering, drift, barriers, local collision response |
| `public/js/input.js` | Keyboard, touch buttons, device-orientation steering, auto-gas |
| `public/js/net.js` | WebSocket connection and basic server-clock synchronization |
| `public/js/audio.js` | WebAudio engine tone, countdown beeps, and collision thud |
| `public/style.css` | Full-screen responsive menu, HUD, landscape touch layout, safe-area spacing |
| `public/sw.js` | Same-origin network-first caching and offline shell fallback |

## Features that currently work

### Menu, garage, and race flow

- Eight selectable procedural car designs are available.
- Car selection persists locally through `localStorage`.
- The garage displays a color swatch, name, tagline, and speed, acceleration, and handling bars.
- A user can start a practice race without a server.
- A user can create a private room or join a room by code.
- The host can start the race and restart it after results.
- The game has a five-second synchronized countdown based on a basic server-clock offset.
- The race uses three laps.
- The results screen ranks the local player and the connected opponent using finish time or progress.

### Driving and rendering

- The scene uses a procedural Three.js track with road, curbs, barriers, start gantry, ground, fog, lighting, and instanced trees.
- Cars are original shape-built meshes. No external vehicle models are loaded.
- A fixed physics step of 120 Hz drives the local car.
- Acceleration, braking, reverse movement, steering, lateral grip, handbrake drift, speed limiting, and barrier response are implemented.
- A local car can collide with the remote car from the local client’s perspective. The remote car is not physically simulated by the local client.
- The camera follows the local car and adjusts distance and field of view with speed.
- The HUD displays lap, position, time, best lap, speed, countdown, and status banners.

### Input and mobile support

- Keyboard controls support W/A/S/D and arrow keys.
- Touch controls provide left, right, gas, brake, and drift buttons.
- The game can use device orientation as steering where the browser grants permission.
- Auto-gas and inverted tilt options exist.
- The interface requests landscape orientation visually on portrait touch devices.
- Fullscreen and screen-orientation lock are attempted when supported.
- CSS includes safe-area offsets for mobile devices.

### Audio and installation

- WebAudio engine sound, countdown beeps, and collision sounds are implemented.
- Sound can be muted.
- The service worker caches successful same-origin GET responses and falls back to the cache when offline.
- The manifest and Apple touch icon support installation to a mobile home screen.

## Two-player implementation

The current multiplayer flow is a room relay model.

1. Player 1 sends `create` with a selected car.
2. The server creates a five-character room code from a restricted alphabet.
3. Player 2 sends `join` with the code and selected car.
4. The server broadcasts the player list to both clients.
5. The host sends `start`.
6. The server sends a common future `startAt` timestamp and player slots.
7. Each client simulates its own car locally.
8. Each client sends compact car state packets about every 50 milliseconds.
9. The server relays those packets to the other client.
10. The receiving client dead-reckons and interpolates the remote car.

The server currently limits each room to two players. A host leaving closes the room for the remaining player. A non-host leaving returns the room to the lobby. There is no reconnection token or state restoration.

The current architecture is responsive for casual play because the local player is simulated immediately. It is not authoritative. Clients report position, velocity, progress, lap data, finish state, and finish time. The server does not validate movement, lap crossings, collisions, race timing, or results.

The room code is generated with `Math.random()`. The code is short and usable for casual private play, but it is not an authenticated session credential. Rooms are held only in server memory and disappear on process restart.

## AI audit

No AI racer implementation exists.

`main.js` creates racers only from the server-provided player list or the single local practice player. `physics.js` only advances a car when it receives input. No file contains an AI controller, waypoint follower, target speed model, overtaking behavior, difficulty setting, navigation planner, or AI personality.

The current `target` field on a racer stores the latest remote-player packet. It is interpolation state, not an AI target. The current `slot` field is a starting-grid slot, not an AI identity or behavior model.

The current six-racer requirement therefore needs a new race-participant layer. It cannot be enabled by changing `MAX_PLAYERS` alone.

## Feature audit against the target vision

| Area | Current state | Assessment |
|---|---|---|
| Six racing positions | Two grid slots are supported by `gridPose`; server allows two players | Missing |
| One human plus five AI | No AI controller or AI participants | Missing |
| AI personalities | None | Missing |
| Easy/Medium/Hard | None | Missing |
| AI navigation | None | Missing |
| AI overtaking and avoidance | None | Missing |
| Proper six-racer finishing order | Ranking supports any present racers, but only one or two exist | Partial |
| Two human players | Create/join room and live state relay work | Implemented, non-authoritative |
| Four AI fill remaining positions online | No AI | Missing |
| Private room code | Five-character room code and join flow work | Implemented for casual rooms |
| Copy room code | UI copies an invite URL containing the room code | Partial; add a direct Copy Room Code action for the requested UX |
| Room access control | Code possession is the only access check | Weak |
| Reconnection | None | Missing |
| Host migration | Host departure closes the room | Missing |
| Server race authority | Server starts races but does not simulate or validate them | Missing |
| Car selection | Eight cars with persistent local selection | Implemented |
| Character selection | No character system; cars are the only selectable identity | Missing |
| Tracks | One procedural track | Partial |
| Physics | Local arcade physics with barrier response | Implemented locally |
| Steering and acceleration | Keyboard, touch, and tilt | Implemented |
| Braking and drift | Brake and handbrake behavior | Implemented |
| Boosts and power-ups | No power-up data, spawning, pickup, or effects | Missing |
| Car collisions | Local client pushes itself away from remote state | Partial and non-authoritative |
| Lap counting | Client-side progress and crossings | Partial and cheatable |
| Countdown | Shared start timestamp and local countdown | Implemented for current model |
| Results | Local ranking of known racers | Partial and client-trusted |
| Menus and navigation | Main menu, lobby, HUD, results, exit flow | Implemented |
| Sound and music | Procedural WebAudio effects; no music system | Partial |
| Touch controls | On-screen controls and optional tilt | Implemented |
| Settings and graphics | Sound, auto-gas, tilt, invert, fullscreen; no quality setting | Partial |

## Bugs and incomplete behavior found during inspection

### Multiplayer correctness

- The server trusts client-reported position, velocity, progress, lap best, finish state, and finish time.
- A client can send arbitrary state packets that the server relays without validation.
- Lap counting runs independently on each client. The server does not verify track crossing direction, speed, or lap order.
- Collisions are not resolved consistently because each client simulates only its own car and receives the other car as a smoothed target.
- A host disconnect closes the room instead of migrating host responsibility or allowing reconnection.
- There is no reconnect token, player identity persistence, or grace period.
- Rooms are in-memory only and have no expiration policy, capacity management beyond two players, or observability.
- The current “Copy invite link” action copies a URL rather than a room code, while the target requirement explicitly asks for a Copy Room Code button.
- The server changes a room back to lobby after a non-host leaves, but there is no explicit race-state cleanup or snapshot protocol for a returning player.

### Race model

- The client begins a race with one player in online mode if the host starts before another player joins. That is useful as practice, but it is not the target six-racer online mode.
- The race participant list is created from connected human clients only.
- There are no power-up or boost systems, despite the target vision requiring them.
- There is one track and no track-selection abstraction in the UI.
- There is no authoritative finish barrier or server-owned race clock.

### Mobile and performance risks

- The renderer enables antialiasing and shadow maps globally.
- Shadow map size is fixed at 1024, and the scene uses a directional shadow light.
- The scene creates a large ground plane, procedural textures, a detailed road mesh, barriers, and up to 420 instanced trees.
- Device pixel ratio is capped at 2, which is reasonable, but there is no user-facing low-quality mode or dynamic resolution scaling.
- There is no WebGL context-loss recovery.
- Device orientation handling depends on platform permissions, orientation APIs, and a user gesture. The fallback is touch controls.
- `screen.orientation.lock()` is attempted but may fail on iOS Safari or installed web apps depending on browser state.
- The game disables page scrolling and browser gestures globally. This is appropriate during play but can make menu accessibility and text-input behavior harder on small devices.
- There is no reduced-motion option, battery-aware mode, or background-tab simulation policy.
- The service worker can cache dynamic resources indefinitely within its versioned cache. Cache invalidation requires changing the cache name.

### Maintainability and testing

- There is no automated test suite.
- There are no unit tests for track location, lap crossing, physics, room state, message validation, or ranking.
- There are no integration tests for two WebSocket clients.
- `server.js` starts listening at module load time, which makes isolated server testing more difficult.
- The client and server share no message schema or validation module.
- The game logic is concentrated in `main.js`, which makes the future participant, race-authority, and power-up systems harder to test in isolation.

## Recommended six-racer architecture

The next architecture should separate the race model from rendering and input.

### Participant model

Create a shared participant record for six slots:

- Stable participant ID.
- Human or AI type.
- Player connection ID when human.
- Car selection.
- AI difficulty and personality when AI.
- Grid slot.
- Authoritative transform and velocity.
- Lap, checkpoint, progress, finished state, and finish timestamp.
- Current power-up inventory and active effects.

The default race should create one human participant and five AI participants. An online private room should replace one AI slot with the second human and keep four AI slots.

### Track navigation

Extend the existing track data with checkpoint sectors and a centerline-based navigation graph. The existing `locate()` result already provides segment index, distance along track, lateral distance, and tangent information. That can support a first AI version without replacing the track engine.

Each AI should maintain:

- A look-ahead target point on the centerline.
- Target lateral offset for overtaking.
- Target speed based on curvature and difficulty.
- Braking distance before corners.
- Recovery logic when off-track or stuck.
- Separation targets for nearby racers.

AI should call the same `stepCar()` function as human racers. Only the input provider should differ. This preserves the existing physics engine and keeps AI behavior testable.

### Difficulty and personality

Use explicit parameters rather than random behavior alone:

- **Easy:** lower target speed, slower reaction, wider racing line, weaker overtaking.
- **Medium:** normal target speed, moderate braking and passing, occasional errors.
- **Hard:** higher target speed, earlier planning, stronger recovery, tighter passing gaps.

Personality can adjust aggression, preferred line, risk tolerance, acceleration usage, and collision avoidance distance. AI must navigate the track independently instead of following the human’s position.

### Race authority

For competitive correctness, the server should own the race simulation or at least own checkpoint and result validation. The recommended path is:

1. Server creates the race seed, participants, track ID, car IDs, start timestamp, and rules.
2. Server advances AI and validates human input at a fixed simulation rate.
3. Clients send input commands rather than authoritative transforms.
4. Server broadcasts snapshots with sequence numbers and server time.
5. Clients predict their own car and reconcile to authoritative snapshots.
6. Server owns checkpoints, laps, power-ups, collisions, finish order, and race completion.

This is a larger change than the current relay model. A staged migration can initially keep client-side prediction while moving lap validation and finish results to the server.

## Recommended private room-code architecture

Keep the current WebSocket room concept, but add a formal room lifecycle.

- Generate room codes with a cryptographically secure source such as `crypto.randomInt`.
- Use a longer code or rate-limit failed joins if rooms are public-facing.
- Store a server-side room object with owner, participants, race state, creation time, last activity, and reconnect records.
- Give each participant a random session token that is returned only to the joining client.
- Require the token for reconnection and race messages.
- Add explicit messages for `room-created`, `room-state`, `ready`, `start`, `input`, `snapshot`, `powerup`, `finish`, `reconnect`, and `room-closed`.
- Add a room expiration timer for abandoned lobbies.
- Add a short host-disconnect grace period and host migration to the remaining human player.
- Keep the Copy Room Code action separate from Copy Invite Link. The invite link can remain as an optional convenience.
- Reject joins once the race is underway unless the session token belongs to a reconnecting player.
- Validate car IDs, message sizes, input ranges, sequence numbers, and message frequency on the server.

A single Node process is sufficient for an initial release. If rooms must scale across processes, add a shared state layer such as Redis and route WebSocket connections consistently. That is not required for the current two-player prototype.

## Files expected to change in the implementation phase

### First phase: extract and test existing logic

- `public/js/main.js`: split race state, participant management, and race lifecycle into smaller modules.
- `public/js/physics.js`: add deterministic helpers and tests without changing current driving feel.
- `public/js/track.js`: expose checkpoints, centerline targets, and track IDs.
- New `public/js/race.js`: participant state, laps, ranking, start, finish, and race rules.
- New `public/js/ai.js`: AI input generation and difficulty/personality parameters.
- New test files for track queries, physics, ranking, and AI steering.

### Second phase: six racers and offline practice

- `public/js/main.js`: instantiate one human plus five AI racers in practice mode.
- `public/index.html`: add racer count/mode and difficulty UI only if the product decision requires it.
- `public/style.css`: style six-racer lobby/results and mobile settings.
- `server.js`: prepare participant and race-state message shapes for online mode.

### Third phase: authoritative online rooms

- `server.js`: room lifecycle, secure codes, reconnect tokens, validated inputs, authoritative race state, AI simulation, power-up events, finish results, and host migration.
- `public/js/net.js`: reconnect, snapshots, sequence numbers, input messages, and authoritative clock.
- `public/js/main.js`: prediction/reconciliation and online participant rendering.
- New shared schema/validation module if the project remains unbundled, or a small server/client shared folder.

### Fourth phase: power-ups and product polish

- New power-up module used by both server and client.
- `public/js/audio.js`: power-up and race-result sounds, optional music, mute persistence.
- `public/index.html` and `public/style.css`: power-up HUD, six-racer results, settings, and direct room-code copying.
- `public/sw.js`: cache versioning and an explicit asset manifest if offline support is expanded.

## Testing strategy

### Existing verification completed

- `npm ci` completed with no reported vulnerabilities at audit time.
- `node --check server.js` passed.
- `node --check` passed for every file in `public/js/`.
- A local server smoke test passed on port 4173.
- `GET /` returned the expected Turbo Racers homepage.
- The repository working tree remained unchanged by the audit.

### Tests required before implementation is considered complete

1. **Physics tests:** acceleration, braking, reverse, drift, barrier response, and deterministic fixed-step behavior.
2. **Track tests:** centerline lookup, wraparound, lateral distance, checkpoints, lap crossing, wrong-way movement, and reset behavior.
3. **AI tests:** independent navigation, corner braking, recovery, overtaking, separation, difficulty differences, and no dependence on the human player’s position.
4. **Race tests:** six participants, start countdown, simultaneous start, laps, ties, finish ordering, and abandoned racers.
5. **Power-up tests:** spawn determinism, pickup ownership, effect duration, collision interaction, and snapshot replay.
6. **WebSocket integration tests:** create, join, full room, invalid code, duplicate messages, disconnect, reconnect, host migration, race start, input validation, and server results.
7. **Mobile browser tests:** iPhone Safari and installed web app, touch controls, tilt permission, landscape layout, safe-area margins, fullscreen behavior, WebGL context loss, and low-end performance.
8. **Load tests:** concurrent rooms, heartbeat cleanup, message rate limits, memory usage, and server restart behavior.
9. **Manual two-device test:** two phones on different networks should create, join, start, drive, finish, and replay a room without relying on client-reported results.

## Phased implementation recommendation

### Phase 0 — preserve and modularize

Freeze the current visual identity and driving constants. Extract pure race and track helpers. Add tests before changing multiplayer behavior.

### Phase 1 — offline six-racer practice

Add five AI participants using the current car meshes, track geometry, and `stepCar()` physics. Validate independent navigation and finish ordering before introducing networking.

### Phase 2 — server room lifecycle

Add secure room codes, session tokens, room expiration, ready state, reconnection, and host migration. Keep the current two-human room flow available while the protocol evolves.

### Phase 3 — online six-racer race

Move race state and AI simulation to the server. Send player inputs upstream and snapshots downstream. Add prediction and reconciliation on clients.

### Phase 4 — power-ups and content

Add server-owned power-ups, effects, sounds, additional tracks, and a six-racer results presentation.

### Phase 5 — mobile and production hardening

Add quality settings, performance telemetry, WebGL recovery, cache versioning, abuse controls, load tests, and iPhone testing across Safari and installed mode.

## Risks and decisions to resolve

- Server-authoritative simulation will change the current networking model and may require tuning the feel of prediction and reconciliation.
- The existing physics is intentionally arcade-like. AI and server simulation should reuse it rather than introduce a second vehicle engine.
- One generated track is enough for the first six-racer milestone, but the product needs a track-selection decision before content work expands.
- The game currently has cars but no characters. The product should decide whether characters are cosmetic racers, drivers attached to cars, or out of scope.
- Power-ups need a defined design before networking their effects. The server must own their results even if the client renders the visuals.
- iPhone performance depends on device generation. A low-quality rendering mode should be planned before adding more scenery or post-processing.
- The current service worker improves shell availability but does not make online rooms available offline and can retain stale assets until its cache version changes.

No implementation should begin until the team approves the participant model, server-authority boundary, room reconnect behavior, and the first AI milestone.