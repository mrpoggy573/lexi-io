# Lexi.Io

A multiplayer bee game. Claim flowers, make honey, avoid wasps.

- 4 servers: Meadow, Garden, Orchard, Valley
- Each server holds up to 10 players
- Bots fill each server up to 8 bees. When a player joins, a bot leaves; when a player leaves, a bot comes back.
- Rounds last 3 minutes, then a 10 second break with the results.

## Play on your computer

1. Install Node.js (version 18 or newer).
2. In this folder, run `npm install` once, then `npm start`.
3. Open http://localhost:3000

## Put it on Render

1. Put this folder in a GitHub repository (the `node_modules` folder is not needed).
2. On render.com, click **New** > **Web Service** and pick the repository.
3. Use these settings (Render reads them from `render.yaml` if you use **New** > **Blueprint** instead):
   - Runtime: Node
   - Build command: `npm install`
   - Start command: `npm start`
4. When it finishes, open the link Render gives you. Share that link with friends.

Note: free Render services fall asleep after about 15 minutes with no visitors. The first visit after that takes up to a minute to load.

## Changing things

At the top of `server.js`:

- `ROOM_NAMES`: the server names (add or remove names to change how many servers there are)
- `MAX_PLAYERS`: players allowed per server
- `TARGET_BEES`: how many bees bots fill up to
- `ROUND_TIME`: round length in seconds
