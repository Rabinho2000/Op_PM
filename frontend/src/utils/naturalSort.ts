/** Compara nomes em blocos de texto e números, tratando ponto e vírgula como decimal. */
export function compareNatural(left: string, right: string, locale = "pt-PT"): number {
  const leftParts = left.match(/\d+(?:[.,]\d+)?|[^\d]+/g) ?? [];
  const rightParts = right.match(/\d+(?:[.,]\d+)?|[^\d]+/g) ?? [];
  const sharedLength = Math.min(leftParts.length, rightParts.length);

  for (let index = 0; index < sharedLength; index += 1) {
    const leftPart = leftParts[index];
    const rightPart = rightParts[index];
    const leftIsNumber = /^\d/.test(leftPart);
    const rightIsNumber = /^\d/.test(rightPart);
    let comparison: number;

    if (leftIsNumber && rightIsNumber) {
      const leftNumber = Number(leftPart.replace(",", "."));
      const rightNumber = Number(rightPart.replace(",", "."));
      comparison = leftNumber - rightNumber;
    } else if (leftIsNumber !== rightIsNumber) {
      comparison = leftIsNumber ? -1 : 1;
    } else {
      comparison = leftPart.localeCompare(rightPart, locale, { sensitivity: "base" });
    }

    if (comparison !== 0) return comparison < 0 ? -1 : 1;
  }

  if (leftParts.length !== rightParts.length) return leftParts.length - rightParts.length;
  return left.localeCompare(right, locale, { sensitivity: "variant" });
}
