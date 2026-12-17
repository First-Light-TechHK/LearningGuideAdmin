/** Portable paths carry the digest even in packages with no optional checksums file. */
export function packageImageDigest(src: string) {
  return /^media\/inline\/([a-f0-9]{64})\.(?:png|jpg|gif|webp)$/.exec(src)?.[1];
}

export function invalidPackageImage(src: string) {
  return /^\/api\/backoffice\/courses\//i.test(src) ||
    (/^media\/inline\//i.test(src) && !packageImageDigest(src));
}
