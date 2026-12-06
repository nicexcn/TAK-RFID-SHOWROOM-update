interface MatchableProduct {
  productCode?: string | null;
  rfidTag?: string | null;
}

export interface BulkImageMatch<F, P> {
  file: F;
  product: P;
  n: number; // 0 = cover (bare name), N = "-N"/"_N" suffix
}

// Codes may contain spaces even when filenames omit them; preserve dashes for suffix matching.
function norm(value: string | null | undefined) {
  return (value ?? "").toLowerCase().replace(/\s+/g, "");
}

export function matchBulkImages<F extends { name: string }, P extends MatchableProduct>(
  files: readonly F[],
  products: readonly P[],
): { matched: BulkImageMatch<F, P>[]; unmatched: string[] } {
  const byCode = new Map<string, P>();
  const byTag = new Map<string, P>();
  for (const product of products) {
    const code = norm(product.productCode);
    const tag = norm(product.rfidTag);
    if (code) byCode.set(code, product);
    if (tag) byTag.set(tag, product);
  }

  const matched: BulkImageMatch<F, P>[] = [];
  const unmatched: string[] = [];
  for (const file of files) {
    const leaf = file.name.split(/[\\/]/).pop()!;
    const base = norm(leaf.replace(/\.[^.]+$/, ""));
    let product = byCode.get(base) || byTag.get(base);
    let n = 0;
    if (!product) {
      const suffix = base.match(/^(.+)[-_](\d+)$/);
      if (suffix) {
        product = byCode.get(suffix[1]) || byTag.get(suffix[1]);
        n = parseInt(suffix[2], 10);
      }
    }
    if (product) matched.push({ file, product, n });
    else unmatched.push(file.name);
  }
  return { matched, unmatched };
}
