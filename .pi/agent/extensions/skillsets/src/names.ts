const ADJECTIVES = `
angry atomic awkward bashful bold bouncy brave caffeinated chunky clumsy cosmic cranky crispy
curious dapper dizzy dramatic drowsy electric fancy fearless feral fluffy funky fuzzy gentle giddy
glorious grumpy happy hasty heroic hungry jolly laughing lazy lonely loud lucky lunar majestic
mellow mighty moody mysterious naughty nerdy nimble noisy peppy polite proud quiet rapid rebel
reckless rowdy royal rusty salty sassy shady silent silly sleepy slippery sneaky snazzy soggy
spicy stealthy stubborn sunny swift tiny turbo unhinged velvet wandering wicked wild wise wobbly
wonky zany zesty
`
  .trim()
  .split(/\s+/)

const NOUNS = `
alpaca ape ass badger bandit bat bear beaver bison buffalo burrito cactus camel capybara cheetah
cobra comet condor cougar coyote crab dingo dolphin donkey dragon duck eagle falcon ferret fox
gecko gibbon giraffe goat goose gopher gorilla hamster hawk hedgehog hippo hornet hyena iguana
jackal jaguar kraken lemur llama lobster lynx mammoth mantis marmot meerkat mongoose moose narwhal
ninja noodle octopus otter owl panda panther parrot pelican penguin pickle pigeon pirate platypus
possum puffin raccoon raven rhino rooster salamander shark sloth squid stallion taco tiger toucan
viking waffle walrus weasel wizard wolf wombat yak yeti
`
  .trim()
  .split(/\s+/)

function pick(words: string[], random: () => number): string {
  return words[Math.floor(random() * words.length)] ?? ''
}

export function randomName(
  taken: ReadonlySet<string>,
  random = Math.random,
): string {
  let name = ''
  for (let attempt = 0; attempt < 50; attempt++) {
    name = pick(ADJECTIVES, random) + pick(NOUNS, random)
    if (!taken.has(name)) return name
  }
  return uniqueName(name, taken)
}

export function uniqueName(name: string, taken: ReadonlySet<string>): string {
  let candidate = name
  for (let n = 2; taken.has(candidate); n++) candidate = `${name}-${n}`
  return candidate
}

export class NameSuggestions {
  private readonly history: string[]
  private index = 0

  constructor(
    private readonly taken: ReadonlySet<string>,
    first?: string,
  ) {
    this.history = [first ?? randomName(taken)]
  }

  get current(): string {
    return this.history[this.index] ?? ''
  }

  next(): string {
    this.index++
    if (this.index === this.history.length) {
      this.history.push(randomName(new Set([...this.taken, ...this.history])))
    }
    return this.current
  }

  previous(): string {
    this.index = Math.max(0, this.index - 1)
    return this.current
  }
}
