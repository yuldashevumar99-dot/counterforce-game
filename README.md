# Counterforce

A strategy game where you don't lose because you're weak. You lose because you run out of interceptors.

**[Play it in your browser](https://yuldashevumar99-dot.github.io/counterforce-game/)**. No account, no install, no ads.

[![Forty cheap drones empty an air defence. Then the missiles go through.](docs/strike.gif)](https://yuldashevumar99-dot.github.io/counterforce-game/)

A drone costs $12,000 in this game. Stopping it costs the enemy an interceptor. Send enough drones and the best air defence on the map becomes a very expensive truck.

1. **Look.** Click an air defence and count its interceptors.
2. **Empty it.** Send drones until it has nothing left to fire.
3. **Go through.** Hit the headquarters with something heavy before a supply depot refills the gap.
4. **Watch your own magazines.** Two opponents are doing the same math about you.

Destroy both headquarters in eight minutes. Lose yours and it's over.

![The 3D view: a headquarters and air defence launchers on a plain](docs/base.jpg)

## The part I like

The whole war is a pure function. The same seed and the same orders give the same result, down to the last bit, every time.

That's harder than it sounds. JavaScript doesn't promise that two browsers agree on the last digit of `Math.sin`. One different digit is a different war. So the simulation bans `Math.sin`, `Math.pow`, `Math.random`, the clock and ten more, and a test reads every file to make sure nobody cheats. Me included. The rules are in [STANDARDS.md](STANDARDS.md).

- The map has 2,097,152 cells. That's 6.4 MB, sent as 126 KB.
- There's no server. Everything runs in your tab.
- One test fires 40 drones at a site with 20 interceptors. If it ever fails, it isn't a bug, it stopped being this game.

## What doesn't work

- **The ground war.** There's a second mode in the code where countries fight over borders. It wasn't good, so it's switched off, and its four tests are skipped.
- **The opponents.** If you know the trick above, Standard is too easy. A short script beats it in one minute.
- **The numbers.** They're made for a game. Don't plan anything with them.

## Run it

You need Node 22.22 or later.

```bash
npm ci
npm run dev      # http://localhost:5173
npm test
npm run build
```

## Credits

Built with AI coding agents. Music: “Intervention” by [Scott Buckley](https://www.scottbuckley.com.au), CC BY 4.0. 3D by [Babylon.js](https://www.babylonjs.com/), borders from [Natural Earth](https://www.naturalearthdata.com/). Everyone else is in [THIRD_PARTY.md](THIRD_PARTY.md).

Play it, read it, learn from it. If you want to use the code in something else, ask me first.
