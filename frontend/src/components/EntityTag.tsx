import { Fragment, ReactNode } from "react";
import { EntityKind, entityStyle, useEntityColor } from "../theme/entityColors";

/** Nome de um PM ou instalador. Com cor definida aparece como etiqueta nessa
 *  cor; sem ela, é só o texto, como sempre foi. */
export default function EntityTag({
  kind,
  id,
  name,
  children,
}: {
  kind: EntityKind;
  id?: string | null;
  name: string | null | undefined;
  /** Texto a mostrar, se for diferente do nome (por exemplo «Instalador / Equipa»). */
  children?: ReactNode;
}) {
  const color = useEntityColor(kind, id, name);
  if (!name) return null;
  if (!color) return <>{children ?? name}</>;
  return (
    <span className="entity-tag entity-colored" style={entityStyle(color)} title={name}>
      {children ?? name}
    </span>
  );
}

/** Junta partes de uma legenda com « · », saltando as vazias. */
export function MetaLine({ parts }: { parts: ReactNode[] }) {
  const visible = parts.filter((part) => part !== null && part !== undefined && part !== "" && part !== false);
  return (
    <>
      {visible.map((part, index) => (
        <Fragment key={index}>
          {index > 0 && " · "}
          {part}
        </Fragment>
      ))}
    </>
  );
}
