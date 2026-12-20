import { describe, expect, it } from 'vitest'
import {
  MAX_UNDO, answerDartsUsed, answerDoubleIn, answerDoubleOut, bust, chooseStarter, createSession, matchRecords, overallAverage,
  legAverage, nextLeagueGame, submitScore, undo,
} from './engine'
import { finishOptions } from './checkout'
import type { GameConfig, Session } from './types'

const cfg = (over: Partial<GameConfig> = {}): GameConfig => ({
  mode: { kind: 'x01', start: 501 },
  doubleIn: false,
  doubleOut: false,
  legsToWinSet: 1,
  setsToWin: 1,
  leagueMode: false,
  leagueGameCount: 3,
  ...over,
})

const start = (c: GameConfig, names = ['Ana', 'Ben']) =>
  chooseStarter(createSession(names.map((name) => ({ name, profileId: `p-${name}` })), c), 0)

const play = (s: Session, ...scores: number[]) => scores.reduce(submitScore, s)

describe('x01', () => {
  it('subtracts scores and rotates players', () => {
    const s = play(start(cfg()), 60, 45)
    expect(s.state.players[0].score).toBe(441)
    expect(s.state.players[1].score).toBe(456)
    expect(s.state.currentPlayerIndex).toBe(0)
  })

  it('busts when overshooting and moves on', () => {
    let s = start(cfg({ mode: { kind: 'x01', start: 301 } }))
    s = play(s, 180, 0, 100, 0) // Ana on 21
    s = submitScore(s, 40)
    expect(s.state.players[0].score).toBe(21)
    expect(s.state.players[0].bustCount).toBe(1)
    expect(s.state.currentPlayerIndex).toBe(1)
    expect(s.flash).toMatch(/Bust/)
  })

  it('double out asks for confirmation and a "no" is a bust', () => {
    let s = start(cfg({ mode: { kind: 'x01', start: 301 }, doubleOut: true }))
    s = play(s, 180, 0, 81, 0) // Ana on 40
    s = submitScore(s, 40)
    expect(s.prompt?.type).toBe('doubleOut')
    s = answerDoubleOut(s, false)
    expect(s.state.players[0].score).toBe(40)
    expect(s.state.currentPlayerIndex).toBe(1)
    s = play(s, 0, 40)
    s = answerDoubleOut(s, true)
    expect(s.prompt?.type).toBe('winner')
    expect(s.state.winnerIndex).toBe(0)
  })

  it('leaving 1 with double out is a bust', () => {
    let s = start(cfg({ mode: { kind: 'x01', start: 301 }, doubleOut: true }))
    s = play(s, 180, 0, 80, 0, 40)
    expect(s.state.players[0].score).toBe(41)
    expect(s.state.players[0].bustCount).toBe(1)
  })

  it('double in: a miss scores nothing, a hit opens the player', () => {
    let s = start(cfg({ doubleIn: true }))
    s = submitScore(s, 60)
    expect(s.prompt?.type).toBe('doubleIn')
    s = answerDoubleIn(s, false)
    expect(s.state.players[0].score).toBe(501)
    expect(s.state.currentPlayerIndex).toBe(1)
    s = submitScore(s, 60)
    s = answerDoubleIn(s, true)
    expect(s.state.players[1].score).toBe(441)
    s = submitScore(s, 0) // Ana, zero needs no question
    s = submitScore(s, 60) // Ben already open
    expect(s.prompt).toBeNull()
    expect(s.state.players[1].score).toBe(381)
  })

  it('undo restores the previous turn', () => {
    let s = play(start(cfg()), 100)
    s = undo(s)
    expect(s.state.players[0].score).toBe(501)
    expect(s.state.currentPlayerIndex).toBe(0)
  })

  it('logs every turn in throw order and clears it each leg', () => {
    let s = start(cfg({ mode: { kind: 'x01', start: 301 }, legsToWinSet: 2 }))
    s = play(s, 60, 45)
    s = bust(s)
    expect(s.state.log).toEqual([
      { player: 0, scoreBefore: 301, scored: 60, bust: false },
      { player: 1, scoreBefore: 301, scored: 45, bust: false },
      { player: 0, scoreBefore: 241, scored: 0, bust: true },
    ])
    s = undo(s)
    expect(s.state.log).toHaveLength(2)
    s = answerDartsUsed(play(s, 180, 0, 61), 3) // Ana checks out
    expect(s.prompt?.type).toBe('legWon')
    expect(s.state.log).toEqual([])
  })

  it('bust key records a bust round', () => {
    const s = bust(start(cfg()))
    expect(s.state.players[0].roundHistory[0]).toEqual({ scoreBefore: 501, scored: 0, bust: true })
  })

  it('legs and sets lead to a match winner; leg winner starts next', () => {
    let s = start(cfg({ mode: { kind: 'x01', start: 301 }, legsToWinSet: 2 }))
    s = play(s, 180, 0, 121)
    expect(s.prompt).toEqual({ type: 'legWon', name: 'Ana', nextStarter: 0 })
    expect(s.state.playerLegsWon).toEqual([1, 0])
    s = chooseStarter(s, 1)
    s = play(s, 0, 180, 0, 121)
    expect(s.prompt?.type).toBe('winner')
    expect(s.state.playerSetsWon).toEqual([1, 0])
    const rec = matchRecords(s.state)
    expect(rec.find((r) => r.profileId === 'p-Ana')?.won).toBe(true)
    expect(rec.find((r) => r.profileId === 'p-Ana')?.rounds).toBe(4)
  })
})

describe('darts used on a checkout', () => {
  const x301 = (over: Partial<GameConfig> = {}) => cfg({ mode: { kind: 'x01', start: 301 }, ...over })

  it('offers only dart counts that can make the score', () => {
    expect(finishOptions(24, true)).toEqual([1, 2, 3])
    expect(finishOptions(50, true)).toEqual([1, 2, 3])
    expect(finishOptions(57, true)).toEqual([2, 3])
    expect(finishOptions(57, false)).toEqual([1, 2, 3])
    expect(finishOptions(1, false)).toEqual([1, 2, 3])
    expect(finishOptions(121, false)).toEqual([3])
    expect(finishOptions(170, true)).toEqual([3])
  })

  it('fewer darts give a higher average, in the match and in lifetime stats', () => {
    const ready = play(start(x301()), 180, 0, 97, 0, 24) // Ana finishes 24
    expect(ready.prompt).toEqual({ type: 'dartsUsed', score: 24 })
    const one = answerDartsUsed(ready, 1).state
    const three = answerDartsUsed(ready, 3).state
    expect(overallAverage(three.players[0])).toBeCloseTo(301 / 3)
    expect(overallAverage(one.players[0])).toBeCloseTo((301 / 7) * 3)
    expect(legAverage(one.players[0])).toBeCloseTo((301 / 7) * 3)
    expect(matchRecords(one)[0]).toMatchObject({ rounds: 3, scored: 301, dartsSaved: 2 })
  })

  it('double out takes the count with the same answer', () => {
    const s = answerDoubleOut(play(start(x301({ doubleOut: true })), 180, 0, 97, 0, 24), true, 2)
    expect(s.state.isGameOver).toBe(true)
    expect(overallAverage(s.state.players[0])).toBeCloseTo((301 / 8) * 3)
  })

  it('adds up across legs, and undo takes it back', () => {
    let s = start(x301({ legsToWinSet: 2 }))
    s = answerDartsUsed(play(s, 180, 0, 97, 0, 24), 1)
    expect(s.state.players[0].dartsSaved).toBe(2)
    expect(undo(s).state.players[0]).toMatchObject({ dartsSaved: 0, score: 24 })
    s = answerDartsUsed(play(chooseStarter(s, 0), 180, 0, 97, 0, 24), 2)
    expect(overallAverage(s.state.players[0])).toBeCloseTo((602 / 15) * 3)
  })

  it('reads games saved before dart counts as three darts a turn', () => {
    const s = play(start(x301()), 60, 0, 40)
    delete s.state.players[0].dartsSaved
    expect(overallAverage(s.state.players[0])).toBe(50)
    const done = answerDartsUsed(play(s, 0, 180, 0, 21), 1)
    expect(done.state.players[0].dartsSaved).toBe(2)
  })
})

describe('long matches', () => {
  it('keeps a 25-game, 8-player league small enough to save', () => {
    let s = start(cfg({ leagueMode: true, leagueGameCount: 25 }), Array.from({ length: 8 }, (_, i) => `Player ${i}`))
    let biggest = 0
    while (!s.state.isGameOver) {
      if (s.prompt?.type === 'leagueLegResults') s = nextLeagueGame(s)
      else if (s.prompt?.type === 'dartsUsed') s = answerDartsUsed(s, 1)
      else if (s.prompt) s = chooseStarter(s, 0)
      else s = submitScore(s, Math.min(45, s.state.players[s.state.currentPlayerIndex].score))
      biggest = Math.max(biggest, JSON.stringify(s).length)
    }
    expect(s.state.leagueGamesPlayed).toBe(25)
    expect(s.history).toHaveLength(MAX_UNDO)
    expect(biggest).toBeLessThan(1_500_000)
  })

  it('match average covers every leg and set, not just the current leg', () => {
    let s = start(cfg({ mode: { kind: 'x01', start: 301 }, legsToWinSet: 1, setsToWin: 3 }))
    s = play(s, 180, 30, 121) // Ana wins set 1 in 2 turns; Ben 30 in 1
    expect(s.prompt?.type).toBe('legWon')
    expect(overallAverage(s.state.players[0])).toBe(150.5)
    s = play(chooseStarter(s, 0), 40, 60)
    expect(overallAverage(s.state.players[0])).toBeCloseTo(341 / 3)
    expect(overallAverage(s.state.players[1])).toBe(45)
  })

  it('plays first to 25 legs', () => {
    let s = start(cfg({ legsToWinSet: 25 }))
    while (!s.state.isGameOver) {
      if (s.prompt) s = chooseStarter(s, 0)
      else s = submitScore(s, s.state.currentPlayerIndex === 0 ? Math.min(180, s.state.players[0].score) : 0)
    }
    expect(s.state.playerLegsWon).toEqual([25, 0])
    expect(s.state.winnerIndex).toBe(0)
  })
})

describe('league', () => {
  it('awards points by finishing order and ends after N games', () => {
    let s = start(cfg({ mode: { kind: 'x01', start: 301 }, leagueMode: true, leagueGameCount: 2 }), ['Ana', 'Ben', 'Cy'])
    s = play(s, 180, 0, 0, 121) // Ana finishes first
    expect(s.prompt).toBeNull()
    expect(s.flash).toMatch(/Ana/)
    expect(s.state.currentPlayerIndex).toBe(1)
    s = play(s, 180, 0, 121) // Ben (180), Cy (0), Ben finishes -> Cy auto last
    expect(s.prompt?.type).toBe('leagueLegResults')
    expect(s.state.playerLeaguePoints).toEqual([3, 2, 1])
    s = nextLeagueGame(s)
    expect(s.prompt).toEqual({ type: 'startingPlayer', suggested: 0 })
    s = chooseStarter(s, 2)
    s = play(s, 180, 0, 0, 121) // Cy finishes first
    s = play(s, 180, 0, 121) // Ana 180, Ben 0, Ana checks out; Ben is last
    expect(s.prompt?.type).toBe('leagueFinal')
  })
})

describe('around the clock', () => {
  it('advances targets by hits and finishes past 20', () => {
    let s = start(cfg({ mode: { kind: 'atc' } }))
    for (let i = 0; i < 7; i++) s = play(s, 3, 0)
    expect(s.state.players[0].currentTarget).toBe(21)
    expect(s.prompt?.type).toBe('winner')
    expect(matchRecords(s.state)).toEqual([])
  })
})
