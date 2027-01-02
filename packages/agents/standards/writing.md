# Writing standard

Use this when you write a doc, a pull request, a commit message or a knowledge entry. The reader was not there and cannot ask you. `pnpm check:writing [files]` warns about long sentences, filler phrases and em dashes.

## When rules clash

The earlier item wins:

1. True meaning and certainty.
2. Real names.
3. Clarity.
4. Sentence length.
5. Rhythm.

## Clarity

- **Name who or what acts.**
  Wrong: "The config is reloaded."
  Right: "The daemon reloads the config."
  If you do not know who acts, say so. Do not guess.
- **Use one name per thing.** Do not call it a "job", then a "task", then a "run".
- **Point "it" and "this" at one clear thing.** If two things fit, repeat the name.
  Wrong: "The hub calls the worker after it restarts."
  Right: "After the worker restarts, the hub calls the worker."
- **Explain a label the first time you use it.**
  Wrong: "G2 is blocked."
  Right: "G2, the check for missing routes, is blocked."
- **Put one fact in each sentence, with its condition first.**
  Wrong: "Restart the service and note that logs are cleared, if the disk is full."
  Right: "If the disk is full, restart the service. The restart clears the logs."
- **Never turn a guess into a fact.** Say who reported a claim and what nobody tested.
  You suspect a stale cache but have not tested it.
  Wrong: "A stale cache causes the error."
  Right: "A stale cache likely causes the error. Not tested."

## Limits

- Split a long sentence. Never drop a fact, a condition or a doubt to meet a limit.
- Write an instruction in about 20 words or fewer.
- Write any other sentence in about 25 words or fewer.
- Keep a paragraph to six sentences.
- Put at most three nouns in a row.
  Wrong: "the worker task branch merge check"
  Right: "the check that runs before a worker's task branch merges"

## Hedges

Use one hedge per doubt, and keep your real level of doubt. Keep each separate doubt, and keep who reported it.

Wrong: "This could possibly perhaps be the cause."
Right: "This may be the cause."

Do not drop a hedge to sound sure or to save words.

## Exceptions

Leave these as they are, even when they break a rule above:

- quotes;
- code, commands and error messages;
- text that the user interface shows;
- real names, such as `@wolfpack/harness`.
