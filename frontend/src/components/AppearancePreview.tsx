import Icon from "./Icon";
import "./AppearanceCustomizer.css";

/** Amostra estática com os tokens da app: tudo o que se pode personalizar, num só sítio. */
export default function AppearancePreview() {
  return (
    <section className="ac-preview" aria-label="Pré-visualização">
      <div className="ac-preview__bar">
        <span className="ac-preview__brand">Projetos</span>
        <span className="ac-preview__item is-active">Lista</span>
        <span className="ac-preview__item">Tarefas</span>
        <span className="ac-preview__item is-hover">Mapa</span>
      </div>
      <div className="ac-preview__page">
        <div className="ac-preview__topbar">
          <strong>Título da página</strong>
          <span>Conta</span>
        </div>
        <div className="ac-preview__body">
          <div className="ac-preview__tabs" aria-hidden="true">
            <span className="is-active">Separador aberto</span>
            <span>Outro</span>
          </div>
          <div className="ac-preview__card">
            <h3 className="ac-preview__title">Instalação Sintética A</h3>
            <p className="ac-preview__text">
              Texto principal com um <span className="ac-preview__link">link</span>.
            </p>
            <p className="ac-preview__muted">Texto secundário: 12,5 kWp · início a 12/03</p>
            <div className="ac-preview__actions">
              <span className="btn btn--primary btn--sm">
                <Icon name="check" size={14} /> Principal
              </span>
              <span className="btn btn--sm">Secundário</span>
              <span className="ac-preview__count">3</span>
              <span className="badge tone-brand">Construção</span>
            </div>
          </div>
          <div className="ac-preview__table">
            <div className="ac-preview__head">
              <span>Tarefa</span>
              <span>Prazo</span>
            </div>
            <div>
              <span>Linha normal</span>
              <span>12/03</span>
            </div>
            <div className="is-hover">
              <span>Com o rato por cima</span>
              <span>14/03</span>
            </div>
            <div className="is-active">
              <span>Linha selecionada</span>
              <span>20/03</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
