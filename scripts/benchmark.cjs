// 先 npm run build。可传入另一个版本的 dist/server 目录复测相同输入。
const { resolve } = require('node:path');
const { performance } = require('node:perf_hooks');
const server = resolve(process.argv[2] || 'dist/server');
const { GameEngine } = require(server + '/game');
const { BotBrain } = require(server + '/bot');
const { findAllWinningPlays, findSmallestWinningPlay } = require(server + '/rules');

function random(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

const rng = random(42);
const deck = Array.from({ length: 52 }, (_, id) => ({ r: id >> 2, s: id % 4 }));
const tables = [
  [8], [12, 13], [16, 17, 18], [0, 1, 2, 3],
  [0, 8, 16, 24, 32], [0, 5, 10, 15, 16], [0, 1, 2, 4, 5],
  [0, 1, 2, 3, 8], [0, 4, 8, 12, 16],
].map(ids => ids.map(id => deck[id]));
const examples = Array.from({ length: 144 }, (_, i) => {
  const table = tables[i % tables.length];
  const rest = deck.filter(c => !table.includes(c));
  for (let j = rest.length - 1; j > 0; j--) {
    const k = Math.floor(rng() * (j + 1));
    [rest[j], rest[k]] = [rest[k], rest[j]];
  }
  return { hand: rest.slice(0, 13), table };
});
const players = [0, 1, 2, 3].map(seat => ({ seat, nickname: String(seat) }));

function games() {
  let checksum = 0;
  for (let seed = 1; seed <= 8; seed++) {
    const mode = seed % 2 ? 'dahua' : 'dapengyou';
    const bots = players.map(p => new BotBrain(p.seat, mode));
    let lead = true;
    const engine = new GameEngine(players, mode, {
      rng: random(seed),
      emit(event, data, seat) {
        if (event === 'game:call-result') bots.forEach(b => b.onCallResult(data.callerSeat, data.r, data.s));
        if (event === 'game:team-reveal') bots[seat].onTeamReveal(data);
        if (event === 'game:round-reset') {
          lead = true;
          bots.forEach(b => b.onRoundReset());
        }
        if (event === 'game:play') {
          bots.forEach(b => b.onPlay(data.seat, data.cards, data.remaining, engine.getCardCounts(), lead));
          lead = false;
          for (const card of data.cards) checksum = (checksum * 31 + card.r * 4 + card.s) >>> 0;
        }
      },
    });
    engine.start();
    if (engine.phase === 'calling') {
      const seat = engine.currentSeat;
      const { r, s } = bots[seat].chooseCall(engine.getHand(seat));
      engine.call(seat, r, s);
    }
    while (engine.phase !== 'over') {
      const seat = engine.currentSeat;
      const hand = engine.getHand(seat);
      const counts = engine.getCardCounts();
      const play = engine.currentTable
        ? bots[seat].chooseResponse(hand, engine.currentTable.cards, counts)
        : bots[seat].chooseLead(hand, counts);
      if (play) engine.play(seat, play);
      else engine.pass(seat);
    }
    for (const score of engine.result.scoreChanges) checksum = (checksum * 31 + score) >>> 0;
  }
  return checksum;
}

function bench(name, run) {
  const checksum = run();
  const samples = [];
  for (let i = 0; i < 7; i++) {
    let count = 0;
    const start = performance.now();
    do {
      if (checksum !== run()) throw Error('non-deterministic output');
      count++;
    } while (performance.now() - start < 100);
    samples.push((performance.now() - start) / count);
  }
  samples.sort((a, b) => a - b);
  console.log(name, samples[3].toFixed(4), 'ms/batch', 'checksum', checksum);
}
console.log(process.version, process.platform, process.arch, server);
bench('all responses ×144', () => examples.reduce((n, { hand, table }) =>
  n + findAllWinningPlays(hand, table).length, 0));
bench('smallest response ×144', () => examples.reduce((n, { hand, table }) =>
  n + (findSmallestWinningPlay(hand, table)?.length ?? 0), 0));
bench('4 bots, complete games ×8', games);
