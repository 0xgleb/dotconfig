export const maxCritiquePasses = 2

type ReviewStep<Draft> =
  | { readonly kind: "accepted" }
  | { readonly kind: "revised"; readonly draft: Draft }
  | { readonly kind: "retry" }
  | void

/** A stopped job returns no step. Only validated revisions can reach publication. */
export const polishAndPublish = async <Draft>(
  initial: Draft,
  review: (draft: Draft, pass: number) => Promise<ReviewStep<Draft>>,
  publish: (
    draft: Draft,
    pass: number,
    completion: "critic-accepted" | "author-revised",
  ) => Promise<void>,
) => {
  let draft = initial
  for (let pass = 1; pass <= maxCritiquePasses; pass++) {
    const step = await review(draft, pass)
    if (!step) return
    if (step.kind === "retry") continue
    if (step.kind === "accepted") return publish(draft, pass, "critic-accepted")
    draft = step.draft
    if (pass === maxCritiquePasses)
      return publish(draft, pass, "author-revised")
  }
}
