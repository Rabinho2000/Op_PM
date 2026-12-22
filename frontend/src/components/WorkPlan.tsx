import { FormEvent, useEffect, useState } from "react";
import {
  createTeamAssignment,
  deleteTeamAssignment,
  Installer,
  listInstallers,
  listTeamAssignments,
  Project,
  TeamAssignment,
  updateProjectWorkPlan,
  errorMessage,
} from "../api/client";
import { formatDatePt } from "../utils/dates";
import Icon from "./Icon";
import TeamAssignments from "./TeamAssignments";
import { useToast } from "./Toast";
import { Alert, Badge, Card, Modal } from "./ui";
import EntityTag from "./EntityTag";

// Cartão "Obra" do projeto, numa só área: instalador, datas da obra (uma vez)
// e as equipas afectadas (com o chefe; a janela de cada equipa só aparece
// quando difere da janela da obra). Só é
// editável quando o servidor indica `can_plan_work`; o PATCH continua validado
// no backend (permissão, âmbito, equipa do instalador, datas).
export default function WorkPlanCard({ project, onChanged }: { project: Project; onChanged: (p: Project) => void }) {
  const [open, setOpen] = useState(false);
  const [teamsVersion, setTeamsVersion] = useState(0);
  const hasPlan = project.installer_id !== null || project.work_start_date !== null || project.work_end_date !== null;

  return (
    <>
      <Card
        title="Obra"
        icon="wrench"
        actions={
          project.can_plan_work && (
            <button type="button" className="btn btn--sm" onClick={() => setOpen(true)}>
              {hasPlan ? "Editar plano" : "Planear obra"}
            </button>
          )
        }
      >
        <dl className="kv">
          <dt>Instalador</dt>
          <dd>{project.installer_name ? <EntityTag kind="installer" id={project.installer_id} name={project.installer_name} /> : <span className="muted">Por atribuir</span>}</dd>
          <dt>Datas da obra</dt>
          <dd>
            {project.work_start_date || project.work_end_date ? (
              <>
                {project.work_start_date ? formatDatePt(project.work_start_date) : "—"} a{" "}
                {project.work_end_date ? formatDatePt(project.work_end_date) : "—"}
              </>
            ) : (
              <span className="muted">Por definir</span>
            )}
            {project.work_dates_estimated && (
              <span style={{ marginLeft: 8 }}>
                <Badge tone="warning">Datas estimadas</Badge>
              </span>
            )}
          </dd>
        </dl>
        {project.work_dates_estimated && (
          <p className="small muted" style={{ marginTop: 8 }}>
            Estimadas a partir do modelo do processo (não refletem a realidade). Edite o plano para as confirmar.
          </p>
        )}
        <TeamAssignments project={project} reloadToken={teamsVersion} />
      </Card>
      {open && (
        <WorkPlanModal
          project={project}
          onClose={() => setOpen(false)}
          onSaved={(p) => {
            onChanged(p);
            setTeamsVersion((value) => value + 1);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

function WorkPlanModal({
  project,
  onClose,
  onSaved,
}: {
  project: Project;
  onClose: () => void;
  onSaved: (p: Project) => void;
}) {
  const { notify } = useToast();
  const [installers, setInstallers] = useState<Installer[] | null>(null);
  const [installerId, setInstallerId] = useState(project.installer_id ?? "");
  // Equipas: escolhem-se aqui, junto ao instalador e às datas da obra.
  const [assignments, setAssignments] = useState<TeamAssignment[] | null>(null);
  const [teamIds, setTeamIds] = useState<string[]>([]);
  const [start, setStart] = useState(project.work_start_date ?? "");
  const [end, setEnd] = useState(project.work_end_date ?? "");
  const [confirmDates, setConfirmDates] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    listInstallers()
      .then(setInstallers)
      .catch(() => setError("Não foi possível carregar os instaladores."));
    listTeamAssignments(project.id)
      .then((rows) => {
        setAssignments(rows);
        const current = rows.map((row) => row.team_id);
        setTeamIds(current.length > 0 ? current : project.installer_team_id ? [project.installer_team_id] : []);
      })
      .catch(() => {
        setAssignments([]);
        setTeamIds(project.installer_team_id ? [project.installer_team_id] : []);
      });
  }, [project.id, project.installer_team_id]);

  // Só se oferecem os ativos, mais o que já está atribuído (para não o perder de vista).
  const installerOptions = (installers ?? []).filter((i) => i.is_active || i.id === project.installer_id);
  const selected = (installers ?? []).find((i) => i.id === installerId);
  const teamOptions = (selected?.teams ?? []).filter((t) => t.is_active || teamIds.includes(t.id));

  function chooseInstaller(id: string) {
    setInstallerId(id);
    setTeamIds([]); // as equipas são do instalador anterior
  }

  const toggleTeam = (id: string) =>
    setTeamIds((current) => (current.includes(id) ? current.filter((value) => value !== id) : [...current, id]));

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (start && end && end < start) {
      setError("O fim da obra não pode ser anterior ao início.");
      return;
    }
    const wanted = installerId ? teamIds : [];
    if (wanted.length > 0 && (!start || !end)) {
      setError("Defina as datas da obra para atribuir equipas.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const current = assignments ?? [];
      const installerChanged = (installerId || null) !== project.installer_id;
      // 1) Retira as equipas desmarcadas (todas, se o instalador mudou).
      for (const assignment of current) {
        if (installerChanged || !wanted.includes(assignment.team_id)) await deleteTeamAssignment(project.id, assignment.id);
      }
      const kept = installerChanged ? [] : current.filter((assignment) => wanted.includes(assignment.team_id));
      // Equipa principal antiga (sem afectação): limpa-se se foi desmarcada.
      const legacyRemoved =
        kept.length === 0 && project.installer_team_id !== null && !installerChanged && !wanted.includes(project.installer_team_id);
      // 2) Instalador e datas (as equipas acompanham as datas da obra).
      const updated = await updateProjectWorkPlan(project.id, {
        installer_id: installerId || null,
        ...(legacyRemoved ? { installer_team_id: null } : {}),
        work_start_date: start || null,
        work_end_date: end || null,
        ...(project.work_dates_estimated && confirmDates ? { work_dates_estimated: false as const } : {}),
      });
      // 3) Afecta as equipas novas com as datas da obra (uma equipa principal
      //    antiga, se continuar marcada, passa também a afectação).
      const existing = new Set(kept.map((assignment) => assignment.team_id));
      for (const id of wanted) {
        if (!existing.has(id)) await createTeamAssignment(project.id, { team_id: id });
      }
      notify("Plano da obra atualizado.");
      onSaved(updated);
    } catch (err) {
      setError(errorMessage(err, "Não foi possível guardar o plano da obra."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title="Plano da obra"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" form="workplan-form" className="btn btn--primary" disabled={saving || installers === null || assignments === null}>
            {saving ? "A guardar…" : "Guardar plano"}
          </button>
        </>
      }
    >
      <form id="workplan-form" className="form-grid" onSubmit={handleSubmit} noValidate>
        {error && (
          <div className="span-2">
            <Alert tone="danger">{error}</Alert>
          </div>
        )}
        <div className="field">
          <label htmlFor="wp-installer">Instalador</label>
          <select id="wp-installer" className="select" value={installerId} onChange={(e) => chooseInstaller(e.target.value)}>
            <option value="">— sem instalador —</option>
            {installerOptions.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
                {i.is_active ? "" : " (inativo)"}
              </option>
            ))}
          </select>
        </div>
        <fieldset className="field span-2 workplan-teams" disabled={!installerId}>
          <legend>Equipas</legend>
          {!installerId ? (
            <span className="small muted">Escolha primeiro o instalador.</span>
          ) : teamOptions.length === 0 ? (
            <span className="small muted">Este instalador não tem equipas ativas.</span>
          ) : (
            teamOptions.map((t) => (
              <label key={t.id} className="workplan-teams__option">
                <input type="checkbox" checked={teamIds.includes(t.id)} onChange={() => toggleTeam(t.id)} />
                {t.name}
                {t.leader_name ? <span className="muted"> · chefe {t.leader_name}</span> : null}
                {t.is_active ? "" : <span className="muted"> (inativa)</span>}
              </label>
            ))
          )}
        </fieldset>
        <div className="field">
          <label htmlFor="wp-start">Início da obra</label>
          <input id="wp-start" className="input" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="wp-end">Fim da obra</label>
          <input id="wp-end" className="input" type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} />
        </div>
        {project.work_dates_estimated && (
          <div className="span-2">
            <Alert tone="warning">
              <Icon name="info" size={14} /> As datas atuais são estimadas. Alterá-las confirma-as; se estiverem corretas,
              marque a caixa abaixo.
            </Alert>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 8, marginTop: 8, fontWeight: 500 }}>
              <input type="checkbox" checked={confirmDates} onChange={(e) => setConfirmDates(e.target.checked)} />
              Confirmar as datas como corretas
            </label>
          </div>
        )}
      </form>
    </Modal>
  );
}
