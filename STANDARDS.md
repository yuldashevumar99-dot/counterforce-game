# Rules for the simulation

These cover `src/sim` and `src/design`, the part that decides who wins. The screen, the map and the sound live elsewhere and only read the result.

## 1. Same seed, same orders, same war

Two runs with the same seed and the same orders must end in the same state, down to the last bit. `tests/determinism.test.ts` runs 3,000 ticks twice and compares a hash.

### 1.1 Banned

```
Math.random   Date.now     new Date     performance.now
Math.exp      Math.pow     **           Math.atan2
Math.sin      Math.cos     Math.tan
Math.log      Math.log2    Math.log10   Math.cbrt   Math.hypot
```

The random and clock calls are obvious. The rest are banned because JavaScript doesn't promise the last digit: two browsers can give two different answers for the same `Math.sin`. One different bit is a different war.

`Math.sqrt` is allowed. The floating-point standard says exactly how to round it.

`tests/sim-purity.test.ts` reads every file and fails if one of these shows up.

### 1.2 What to do instead

- Randomness comes from the seeded generator inside the game state. Never from a global one.
- Curves come from integer lookup tables.
- Compare squared distances. Don't take a root just to compare.
- Don't loop over a `Map` or `Set` unless its order is controlled. Sort by id first.

## 2. Units live in the name

`rangeKm`, `speedCellsPerTick`, `delayTicks`. Kilometres and map cells are converted in one place only. Mixing them silently is the most common bug in games like this.

## 3. Hot paths don't allocate

Code that runs for every cell or every missile, every tick, creates no objects, arrays or closures. Pools are made once at the start and never grow. A full pool drops the request.

## 4. One test guards the idea

`tests/saturation.test.ts` fires 40 cheap drones at a site with 20 interceptors and checks that the rest get through. It builds its own numbers and never reads the real weapon table, so balance changes can't break it.

If that test fails, it isn't a bug. The game stopped being the game.
