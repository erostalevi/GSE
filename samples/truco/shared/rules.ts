/** Cards and hand values: French deck with vira, plus envido and flor. Pure. */
export const RANKS = ["4", "5", "6", "7", "Q", "J", "K", "A", "2", "3"] as const;
// Weakest to strongest suit among manilhas.
export const SUITS = ["d", "s", "h", "c"] as const;
export const TARGET = 12;

export type Rank = (typeof RANKS)[number];
export type Suit = (typeof SUITS)[number];
export interface Card {
  r: Rank;
  s: Suit;
}

export const manilhaRank = (vira: Card): Rank => RANKS[(RANKS.indexOf(vira.r) + 1) % RANKS.length];

export const strength = (card: Card, vira: Card): number =>
  card.r === manilhaRank(vira) ? 100 + SUITS.indexOf(card.s) : RANKS.indexOf(card.r);

/** Envido value of one card: ace 1, 2 to 7 their number, figures 0. */
const points = (card: Card) => (card.r === "A" ? 1 : Number(card.r) || 0);

export function envidoPoints(hand: readonly Card[]): number {
  let best = Math.max(0, ...hand.map(points));
  for (let i = 0; i < hand.length; i++) {
    for (let j = i + 1; j < hand.length; j++) {
      if (hand[i].s === hand[j].s) best = Math.max(best, 20 + points(hand[i]) + points(hand[j]));
    }
  }
  return best;
}

export const hasFlor = (hand: readonly Card[]) => hand.length === 3 && hand.every((c) => c.s === hand[0].s);
export const florPoints = (hand: readonly Card[]) => 20 + hand.reduce((sum, c) => sum + points(c), 0);

export function shuffledDeck(): Card[] {
  const deck = SUITS.flatMap((s) => RANKS.map((r) => ({ r, s })));
  const random = new Uint32Array(deck.length);
  crypto.getRandomValues(random);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = random[i] % (i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

/** Who took the hand after these tricks (null = tied trick), or null if it is not over. */
export function handWinner(tricks: readonly (string | null)[], mano: string): string | null {
  const [first, second, third] = tricks;
  if (tricks.length < 2) return null;
  if (tricks.length === 2) {
    if (first === second) return first;
    // One tie: the other trick decides.
    if (first === null) return second;
    return second === null ? first : null;
  }
  return third ?? first ?? second ?? mano;
}
