// Estrutura das páginas autenticadas: sidebar de navegação, cabeçalho com
// o utilizador atual, banner do modo demonstração e área de conteúdo.
import { createPortal } from "react-dom";
import { ReactNode, useCallback, useEffect, useRef, useState, MouseEvent as ReactMouseEvent } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { SolcorLogo } from "./SolcorLogo";
import { getDevUser, getSessionDisplayName, logoutCurrentSession } from "../api/client";
import { getRequestsSummary } from "../api/requests";
import type { Perm } from "../generated/permissions";
import { useSession } from "../session/SessionContext";
import { isInstallerCollaborator } from "../session/installerAccess";
import Icon, { IconName } from "./Icon";
import { Avatar } from "./ui";
import { observeTableCardLabels } from "./tableCardLabels";
import ThemePicker from "./ThemePicker";
import RequestsWidget from "./RequestsWidget";
import ProcessAlertBell from "./ProcessAlertBell";
import QuickSearch from "./QuickSearch";
import { applyLayout, LAYOUT_CHANGE_EVENT, LayoutId, activeLayout } from "../theme/theme";
import { syncAppearanceFromServer } from "../theme/appearance";
import { clearEntityColors, loadEntityColors } from "../theme/entityColors";
import { clearMyPhoto, loadMyPhoto, useMyPhoto } from "../profile/profilePhoto";
import ProfilePhotoModal from "./ProfilePhotoModal";
import AssistantPanel from "../features/assistant/AssistantPanel";
import { clearAssistantEntries } from "../features/assistant/store";

interface NavItem {
  to: string;
  label: string;
  // Secção do menu na formatação «Compacta» (e no «Mais» da navegação no topo).
  group?: NavGroup;
  icon: IconName;
  // Só aparece a quem tem pelo menos uma destas permissões (o servidor
  // volta sempre a validar em cada pedido — isto é só para não mostrar um
  // link que levaria a um 403).
  permission?: Perm | Perm[];
  roles?: string[];
  // Só aparece com esta integração ligada no servidor (/health).
  integration?: string;
  end?: boolean;
}

interface RailTooltip {
  target: string;
  text: string;
  left: number;
  top: number;
}

type NavGroup = "obras" | "trabalho" | "armazem" | "equipa";

const NAV_GROUP_LABELS: Record<NavGroup, string> = {
  obras: "Projetos e obras",
  trabalho: "Trabalho",
  armazem: "Armazém",
  equipa: "Equipa e gestão",
};
const NAV_GROUP_ORDER: NavGroup[] = ["obras", "trabalho", "armazem", "equipa"];

// Destinos sempre visíveis na barra da formatação «Navegação no topo»; o resto vai para «Mais».
const TOP_NAV_PRIMARY = ["/", "/projects", "/tasks", "/planning", "/works", "/inventory"];

export function useLayoutChoice(): LayoutId {
  const [layout, setLayoutState] = useState<LayoutId>(activeLayout);
  useEffect(() => applyLayout(layout), [layout]);
  useEffect(() => {
    const update = () => setLayoutState(activeLayout());
    window.addEventListener(LAYOUT_CHANGE_EVENT, update);
    window.addEventListener("storage", update);
    return () => {
      window.removeEventListener(LAYOUT_CHANGE_EVENT, update);
      window.removeEventListener("storage", update);
    };
  }, []);
  return layout;
}

export const NAV_ITEMS: NavItem[] = [
  { to: "/", label: "Painel", icon: "dashboard", end: true },
  { to: "/projects", group: "obras", label: "Projetos", icon: "folder", permission: ["project.view_all", "project.view_own", "project.view_assigned_installer"] },
  { to: "/costs", group: "obras", label: "Custos", icon: "euro", permission: "cost.view" },
  { to: "/billing", group: "obras", label: "Faturação", icon: "receipt", permission: "payment.view" },
  { to: "/client-reports", group: "obras", label: "Relatórios a clientes", icon: "fileText", permission: ["client_report.view", "client_report.manage"] },
  { to: "/tasks", group: "trabalho", label: "Tarefas", icon: "tasks", permission: ["task.view_all", "task.view_own", "task.view_assigned_installer"] },
  { to: "/inventory", group: "armazem", label: "Inventário", icon: "database", permission: ["inventory.view", "inventory.view_assigned_installer"] },
  { to: "/suppliers", group: "armazem", label: "Fornecedores", icon: "truck", permission: ["supplier.view", "map.view"] },
  { to: "/map", group: "obras", label: "Mapa", icon: "mapPin", permission: "map.view" },
  { to: "/layout-fv", group: "obras", label: "Layout FV", icon: "sun", permission: ["project.view_all", "project.view_own"] },
  { to: "/works", group: "obras", label: "Calendário de obras", icon: "columns", permission: ["project.view_all", "project.view_own", "works_calendar.view_assigned_installer"] },
  { to: "/works/teams", group: "obras", label: "Equipas", icon: "users", permission: ["project.view_all", "project.view_own", "installer_team.view_assigned_installer"] },
  { to: "/planning", group: "trabalho", label: "Planeamento", icon: "calendar", permission: "calendar.view" },
  {
    to: "/performance", group: "equipa",
    label: "Metas e indicadores",
    icon: "flag",
    permission: ["performance.view_all", "performance.view_own"],
  },
  { to: "/activity-report", group: "equipa", label: "Relatório de atividade", icon: "barChart", permission: ["reports.view_all", "reports.view_own"] },
  { to: "/vacations", group: "equipa", label: "Férias e aniversários", icon: "plane" },
  { to: "/vehicles", group: "equipa", label: "Viaturas (beta)", icon: "car", permission: "vehicle.use", integration: "vehicles_enabled" },
  { to: "/time-bank", group: "equipa", label: "Banco de Horas", icon: "clock", permission: ["time_bank.view_own", "time_bank.view_all"] },
  { to: "/credentials", group: "equipa", label: "Credenciais", icon: "key", permission: "app_credentials.view" },
  { to: "/requests", group: "trabalho", label: "Pedidos", icon: "inbox", permission: "requests.manage" },
  { to: "/alerts", group: "trabalho", label: "Alertas", icon: "bell", permission: "process_alert.use" },
  { to: "/my-process", group: "trabalho", label: "As minhas etapas", icon: "listCheck", roles: ["suporte_operacoes"] },
  // O backend autoriza Administrador e Chefe de Operações por papel, mesmo
  // quando o segundo não tem a permissão administrativa genérica.
  { to: "/support", group: "trabalho", label: "Suporte de operações", icon: "user", permission: "admin.manage_users", roles: ["admin", "administrador", "chefe_operacoes"] },
];

export const ADMIN_NAV_ITEMS: NavItem[] = [
  { to: "/installers", label: "Instaladores", icon: "hardHat", permission: "installer.manage" },
  { to: "/reconciliation", label: "Reconciliação de PM", icon: "link", permission: "migration.view" },
  { to: "/status", label: "Estado do sistema", icon: "activity" },
];

// Barra inferior no telemóvel (D-079): os destinos de uso diário. O resto
// continua acessível em "Mais", que abre a gaveta com o menu completo.
export const MOBILE_TAB_PATHS = ["/", "/projects", "/tasks", "/planning"];

const MOBILE_TAB_LABELS: Record<string, string> = { "/planning": "Agenda" };
export const NAV_RAIL_STORAGE_PREFIX = "op_pm_nav_rail_expanded_v1:";

function readNavRailExpanded(accountKey: string): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(`${NAV_RAIL_STORAGE_PREFIX}${accountKey}`) === "true";
  } catch {
    return false;
  }
}

function persistNavRailExpanded(accountKey: string, expanded: boolean): void {
  try {
    window.localStorage.setItem(`${NAV_RAIL_STORAGE_PREFIX}${accountKey}`, String(expanded));
  } catch {
    // A indisponibilidade do armazenamento local não deve bloquear a navegação.
  }
}

const INSTALLER_NAV_PATHS = new Set([
  "/projects",
  "/tasks",
  "/inventory",
  "/works",
  "/works/teams",
  "/time-bank",
]);

const EXACT_PAGE_TITLES: Record<string, string> = {
  "/projects/import": "Importar notas iniciais",
  "/projects/deleted": "Projetos apagados",
};

const PAGE_TITLES: [string, string][] = [
  ["/projects/", "Detalhe do projeto"],
  ["/projects", "Projetos"],
  ["/costs", "Custos"],
  ["/billing", "Faturação"],
  ["/client-reports", "Relatórios a clientes"],
  ["/tasks", "Tarefas"],
  ["/inventory", "Inventário"],
  ["/suppliers", "Fornecedores"],
  ["/credentials", "Credenciais"],
  ["/activity-report", "Relatório de atividade"],
  ["/works/teams", "Equipas"],
  ["/works", "Calendário de obras"],
  ["/installers", "Instaladores"],
  ["/map", "Mapa"],
  ["/layout-fv", "Layout FV"],
  ["/planning", "Planeamento"],
  ["/performance", "Metas e indicadores"],
  ["/vacations", "Férias e aniversários"],
  ["/vehicles", "Viaturas (beta)"],
  ["/time-bank", "Banco de Horas"],
  ["/requests", "Pedidos"],
  ["/alerts", "Alertas"],
  ["/my-process", "As minhas etapas"],
  ["/support", "Suporte de operações"],
  ["/reconciliation", "Reconciliação de PM"],
  ["/status", "Estado do sistema"],
];

function pageTitle(pathname: string): string {
  if (pathname === "/") return "Painel de operações";
  const exactTitle = EXACT_PAGE_TITLES[pathname];
  if (exactTitle) return exactTitle;
  return PAGE_TITLES.find(([prefix]) => pathname.startsWith(prefix))?.[1] ?? "Solcor Operações";
}

export default function Layout({ children }: { children: ReactNode }) {
  const { me, health, can } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const isCableEditor = /^\/projects\/[^/]+\/cables\/[^/]+$/.test(location.pathname);
  const accountKey = me?.user_id ?? me?.email ?? "anonymous";
  const [storedRailExpanded, setRailExpanded] = useState(() => readNavRailExpanded(accountKey));
  const [menuOpen, setMenuOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const myPhoto = useMyPhoto();
  const [openRequestCount, setOpenRequestCount] = useState<number | null>(null);
  const [railTooltip, setRailTooltip] = useState<RailTooltip | null>(null);
  const layout = useLayoutChoice();
  // Na formatação «Compacta» o menu está sempre aberto (as secções precisam dos nomes).
  const railExpanded = layout === "compacta" ? true : storedRailExpanded;
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const railNavRef = useRef<HTMLElement | null>(null);

  const closeMenu = () => {
    setMenuOpen(false);
    menuTriggerRef.current?.focus();
  };

  const toggleMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    menuTriggerRef.current = event.currentTarget;
    setMenuOpen((current) => !current);
  };

  const toggleRail = () => {
    const next = !railExpanded;
    setRailTooltip(null);
    setRailExpanded(next);
    persistNavRailExpanded(accountKey, next);
  };

  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => setRailExpanded(readNavRailExpanded(accountKey)), [accountKey]);
  // A aparência personalizada acompanha a conta: ao entrar, aplica a guardada no servidor.
  useEffect(() => {
    if (accountKey !== "anonymous") {
      void syncAppearanceFromServer(accountKey);
      void loadEntityColors();
      void loadMyPhoto();
    } else {
      clearEntityColors();
      clearMyPhoto();
      clearAssistantEntries();
    }
  }, [accountKey]);
  useEffect(() => setMenuOpen(false), [location.pathname]);
  useEffect(() => setRailTooltip(null), [location]);

  useEffect(() => {
    if (!railTooltip) return undefined;
    const dismissOrRepositionTooltip = () => {
      const focusedElement = document.activeElement;
      if (
        !(focusedElement instanceof HTMLAnchorElement) ||
        !focusedElement.classList.contains("nav-link") ||
        !railNavRef.current?.contains(focusedElement) ||
        focusedElement.getAttribute("href") !== railTooltip.target
      ) {
        setRailTooltip(null);
        return;
      }
      const focusedLink = focusedElement;

      window.requestAnimationFrame(() => {
        const navRect = railNavRef.current?.getBoundingClientRect();
        if (!navRect || document.activeElement !== focusedLink) return;

        const targetRect = focusedLink.getBoundingClientRect();
        const isVisibleInRail =
          targetRect.right > navRect.left &&
          targetRect.left < navRect.right &&
          targetRect.bottom > navRect.top &&
          targetRect.top < navRect.bottom;

        if (!isVisibleInRail) {
          setRailTooltip((current) => (current?.target === railTooltip.target ? null : current));
          return;
        }

        setRailTooltip((current) =>
          current?.target === railTooltip.target
            ? { ...current, left: targetRect.right + 9, top: targetRect.top + targetRect.height / 2 }
            : current
        );
      });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setRailTooltip(null);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("scroll", dismissOrRepositionTooltip, true);
    window.addEventListener("resize", dismissOrRepositionTooltip);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("scroll", dismissOrRepositionTooltip, true);
      window.removeEventListener("resize", dismissOrRepositionTooltip);
    };
  }, [railTooltip]);

  const canManageRequests = can("requests.manage");
  const canUseAssistant = can("ai.use_tools");
  const [assistantOpen, setAssistantOpen] = useState(false);
  const closeAssistant = useCallback(() => setAssistantOpen(false), []);
  // A obra aberta (/projects/{id}...) vai como contexto para o assistente.
  const assistantProjectId = /^\/projects\/([0-9a-f-]{36})(?:\/|$)/i.exec(location.pathname)?.[1] ?? null;

  useEffect(() => {
    if (!canManageRequests) {
      setOpenRequestCount(null);
      return undefined;
    }
    let active = true;
    const loadSummary = () => {
      getRequestsSummary()
        .then((summary) => {
          if (active) setOpenRequestCount(summary.open);
        })
        .catch(() => {
          // A contagem é informativa; a falha não deve perturbar a navegação.
        });
    };
    loadSummary();
    const refresh = window.setInterval(() => {
      if (document.visibilityState === "visible") loadSummary();
    }, 60_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") loadSummary();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      active = false;
      window.clearInterval(refresh);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [canManageRequests]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      const activeElement = document.activeElement instanceof Element ? document.activeElement : null;
      const dialogOpen = document.querySelector('[role="dialog"], [aria-modal="true"], .multiselect[open]');
      if (dialogOpen || target?.closest('select, .multiselect') || activeElement?.closest('select, .multiselect')) return;
      event.preventDefault();
      closeMenu();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [menuOpen]);

  useEffect(() => {
    if (!mainRef.current) return undefined;
    return observeTableCardLabels(mainRef.current);
  }, []);

  useEffect(() => {
    document.title = `${pageTitle(location.pathname)} · Solcor Operações`;
  }, [location.pathname]);

  const displayName = me?.display_name ?? getSessionDisplayName() ?? "Utilizador";
  const roleLabel = me?.role_labels?.join(", ") || me?.roles.join(", ") || "";
  const usingDevLogin = getDevUser() !== null;
  const usesRealOperationalData =
    health?.demo_real_data === true || import.meta.env.VITE_REAL_DATA_INSTANCE === "true";
  const showDemoBanner = Boolean(health?.demo_mode) || usingDevLogin || usesRealOperationalData;

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await logoutCurrentSession();
      navigate("/login");
    } finally {
      setLoggingOut(false);
    }
  }

  const showRailTooltip = (target: HTMLElement, targetKey: string, text: string) => {
    if (railExpanded) return;
    const rect = target.getBoundingClientRect();
    setRailTooltip({
      target: targetKey,
      text,
      left: rect.right + 9,
      top: rect.top + rect.height / 2,
    });
  };

  const hideRailTooltip = (targetKey: string) => {
    setRailTooltip((current) => (current?.target === targetKey ? null : current));
  };

  const renderLink = (item: NavItem) => {
    const hasOpenRequestCount = item.to === "/requests" && openRequestCount !== null && openRequestCount > 0;
    const accessibleLabel = hasOpenRequestCount
      ? `${item.label}, ${openRequestCount} pedidos abertos`
      : item.label;

    return (
      <NavLink
        key={item.to}
        to={item.to}
        end={item.end}
        className="nav-link"
        aria-label={accessibleLabel}
        data-icon={item.icon}
        aria-describedby={railTooltip?.target === item.to ? "sidebar-tooltip" : undefined}
        data-tooltip={item.label}
        onFocus={(event) => showRailTooltip(event.currentTarget, item.to, item.label)}
        onBlur={() => hideRailTooltip(item.to)}
        onClick={() => setRailTooltip(null)}
        onMouseEnter={(event) => showRailTooltip(event.currentTarget, item.to, item.label)}
        onMouseLeave={() => hideRailTooltip(item.to)}
      >
        <Icon name={item.icon} size={20} />
        <span className="nav-link__label">{item.label}</span>
        {hasOpenRequestCount && (
          <span className="nav-link__badge" aria-hidden="true">
            {openRequestCount}
          </span>
        )}
      </NavLink>
    );
  };

  const hasNavPermission = (item: NavItem) => {
    if (isInstallerCollaborator(me) && !INSTALLER_NAV_PATHS.has(item.to)) return false;
    if (item.integration && !health?.integrations[item.integration]) return false;
    if (item.roles?.some((role) => me?.roles.includes(role))) return true;
    if (!item.permission) return !item.roles;
    const codes = Array.isArray(item.permission) ? item.permission : [item.permission];
    return codes.some(can);
  };
  const mainItems = NAV_ITEMS.filter((item) => !(isInstallerCollaborator(me) && item.to === "/")).filter(hasNavPermission);
  const adminItems = ADMIN_NAV_ITEMS.filter(hasNavPermission);
  const groupIndex = (item: NavItem) => (item.group ? NAV_GROUP_ORDER.indexOf(item.group) : -1);
  // Na formatação «Compacta» o menu aparece agrupado por secções.
  const sidebarItems = layout === "compacta" ? [...mainItems].sort((a, b) => groupIndex(a) - groupIndex(b)) : mainItems;
  const currentItem = [...mainItems, ...adminItems]
    .filter((item) => (item.to === "/" ? location.pathname === "/" : location.pathname.startsWith(item.to)))
    .sort((a, b) => b.to.length - a.to.length)[0];
  const currentGroupLabel = currentItem?.group
    ? NAV_GROUP_LABELS[currentItem.group]
    : adminItems.includes(currentItem as NavItem)
      ? "Administração"
      : null;
  const searchPages = [...mainItems, ...adminItems].map((item) => ({ to: item.to, label: item.label, icon: item.icon }));
  const topPrimary = mainItems.filter((item) => TOP_NAV_PRIMARY.includes(item.to));
  const topMore = mainItems.filter((item) => !TOP_NAV_PRIMARY.includes(item.to)).sort((a, b) => groupIndex(a) - groupIndex(b));
  const mobilePaths = isInstallerCollaborator(me) ? ["/", "/projects", "/tasks", "/works"] : MOBILE_TAB_PATHS;
  const mobileTabs = mobilePaths.map((path) => mainItems.find((item) => item.to === path)).filter(
    (item): item is NavItem => Boolean(item),
  );

  const environmentName = health ? `Ambiente: ${health.app_env}` : "Op_PM";
  const environmentDetails = usesRealOperationalData
    ? `${environmentName} · dados reais`
    : health?.demo_mode
      ? `${environmentName} · demonstração`
      : environmentName;

  return (
    <div className={`app-shell ${railExpanded ? "app-shell--sidebar-expanded" : ""}`}>
      <a href="#conteudo" className="skip-link">
        Saltar para o conteúdo
      </a>

      <aside
        className={`sidebar ${railExpanded ? "sidebar--expanded" : "sidebar--compact"} ${menuOpen ? "open" : ""}`}
        id="menu-principal"
      >
        <NavLink to="/" className="sidebar__brand" aria-label="Op_PM — página inicial">
          <SolcorLogo height={24} />
          <span className="brand-text">
            <span className="brand-name">Operações</span>
            <span className="brand-sub">Gestão de obra</span>
          </span>
        </NavLink>
        <nav className="sidebar__nav" aria-label="Navegação principal" ref={railNavRef}>
          {sidebarItems.map((item, index) => {
            const showGroup = layout === "compacta" && item.group && item.group !== sidebarItems[index - 1]?.group;
            return showGroup && item.group ? (
              <div key={`group-${item.group}`} className="nav-group">
                <span className="nav-group__label">{NAV_GROUP_LABELS[item.group]}</span>
                {renderLink(item)}
              </div>
            ) : (
              renderLink(item)
            );
          })}
          {adminItems.length > 0 && (
            <div className="sidebar__section" role="separator" aria-label="Administração">
              <span className="sidebar__section-label">Administração</span>
            </div>
          )}
          {adminItems.map(renderLink)}
        </nav>
        <div className="sidebar__footer">
          <button
            type="button"
            className="sidebar__collapse"
            aria-label={railExpanded ? "Recolher navegação" : "Expandir navegação"}
            aria-expanded={railExpanded}
            aria-controls="menu-principal"
            aria-describedby={railTooltip?.target === "sidebar-collapse" ? "sidebar-tooltip" : undefined}
            data-tooltip={railExpanded ? "Recolher navegação" : "Expandir navegação"}
            onFocus={(event) => showRailTooltip(event.currentTarget, "sidebar-collapse", railExpanded ? "Recolher navegação" : "Expandir navegação")}
            onBlur={() => hideRailTooltip("sidebar-collapse")}
            onMouseEnter={(event) => showRailTooltip(event.currentTarget, "sidebar-collapse", railExpanded ? "Recolher navegação" : "Expandir navegação")}
            onMouseLeave={() => hideRailTooltip("sidebar-collapse")}
            onClick={toggleRail}
          >
            <Icon name={railExpanded ? "chevronLeft" : "chevronRight"} size={18} />
            <span className="sidebar__collapse-label">{railExpanded ? "Recolher navegação" : "Expandir navegação"}</span>
          </button>
          <div className="sidebar__environment" aria-hidden="true" title={environmentDetails}>
            <Icon name="info" size={16} />
            <span className="sidebar__environment-text">{environmentDetails}</span>
          </div>
        </div>
      </aside>
      {railTooltip && !railExpanded && (
        <div
          id="sidebar-tooltip"
          className="sidebar-tooltip"
          role="tooltip"
          style={{ left: `${railTooltip.left}px`, top: `${railTooltip.top}px` }}
        >
          {railTooltip.text}
        </div>
      )}
      <div className={`backdrop ${menuOpen ? "open" : ""}`} onClick={closeMenu} aria-hidden="true" />

      <div className={`main-area ${isCableEditor ? "main-area--full-screen" : ""}`}>
        {showDemoBanner && (
          <div className="demo-banner" role="note">
            <Icon name="info" size={16} />
            {usesRealOperationalData
              ? "Instância interna — contém dados operacionais reais. As integrações externas continuam inativas."
              : "Modo demonstração — todos os dados apresentados são sintéticos. Nenhuma integração externa está ativa."}
          </div>
        )}
        {layout === "topo" && (
          <nav className="topnav" aria-label="Navegação principal no topo">
            <NavLink to="/" className="topnav__brand" aria-label="Op_PM — página inicial">
              <SolcorLogo height={20} />
            </NavLink>
            {topPrimary.map((item) => (
              <NavLink key={item.to} to={item.to} end={item.end} className="topnav__link">
                {item.label}
              </NavLink>
            ))}
            {(topMore.length > 0 || adminItems.length > 0) && (
              <details className="topnav__more" key={location.pathname}>
                <summary className="topnav__link">
                  Mais <Icon name="chevronRight" size={14} />
                </summary>
                <div className="topnav__menu">
                  {NAV_GROUP_ORDER.map((group) => {
                    const items = topMore.filter((item) => item.group === group);
                    if (items.length === 0) return null;
                    return (
                      <div key={group} className="topnav__menu-group">
                        <span className="topnav__menu-label">{NAV_GROUP_LABELS[group]}</span>
                        {items.map((item) => (
                          <NavLink key={item.to} to={item.to} className="topnav__menu-link">
                            <Icon name={item.icon} size={16} />
                            {item.label}
                          </NavLink>
                        ))}
                      </div>
                    );
                  })}
                  {adminItems.length > 0 && (
                    <div className="topnav__menu-group">
                      <span className="topnav__menu-label">Administração</span>
                      {adminItems.map((item) => (
                        <NavLink key={item.to} to={item.to} className="topnav__menu-link">
                          <Icon name={item.icon} size={16} />
                          {item.label}
                        </NavLink>
                      ))}
                    </div>
                  )}
                </div>
              </details>
            )}
          </nav>
        )}
        <header className="topbar">
          <span className="topbar__title">
            {layout !== "atual" && currentGroupLabel && (
              <>
                <span className="topbar__crumb">{currentGroupLabel}</span>
                <span className="topbar__crumb-sep" aria-hidden="true">
                  /
                </span>
              </>
            )}
            {pageTitle(location.pathname)}
          </span>
          <span className="topbar__spacer" />
          {layout !== "atual" && <QuickSearch pages={searchPages} />}
          <ProcessAlertBell />
          <RequestsWidget />
          {canUseAssistant && (
            <button
              type="button"
              className="btn assistant-trigger"
              onClick={() => setAssistantOpen((open) => !open)}
              aria-expanded={assistantOpen}
              title="Assistente Claude"
            >
              <Icon name="sparkles" size={16} />
              <span className="assistant-trigger__label">Assistente</span>
            </button>
          )}
          <ThemePicker />
          <div className="user-chip">
            <span className="user-chip__text">
              <span className="user-chip__name">{displayName}</span>
              {roleLabel && <span className="user-chip__role">{roleLabel}</span>}
            </span>
            <button
              type="button"
              className="user-chip__photo"
              onClick={() => setPhotoOpen(true)}
              aria-label="Fotografia de perfil"
              title="Alterar fotografia de perfil"
            >
              <Avatar name={displayName} src={myPhoto} />
            </button>
          </div>
          {photoOpen && createPortal(<ProfilePhotoModal name={displayName} onClose={() => setPhotoOpen(false)} />, document.body)}
          {assistantOpen &&
            canUseAssistant &&
            createPortal(<AssistantPanel projectId={assistantProjectId} onClose={closeAssistant} />, document.body)}
          <button
            type="button"
            className="btn btn--ghost btn--icon"
            onClick={handleLogout}
            disabled={loggingOut}
            aria-label="Terminar sessão"
            title="Terminar sessão"
          >
            <Icon name="logout" />
          </button>
        </header>
        <main id="conteudo" className={`content ${isCableEditor ? "content--full-screen" : ""}`} tabIndex={-1} ref={mainRef}>
          {children}
        </main>
      </div>

      <nav className="bottom-nav" aria-label="Navegação rápida">
        {mobileTabs.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.end} className="bottom-nav__link">
            <Icon name={item.icon} size={22} />
            <span>{MOBILE_TAB_LABELS[item.to] ?? item.label}</span>
          </NavLink>
        ))}
        <button
          type="button"
          className={`bottom-nav__link ${menuOpen ? "active" : ""}`}
          aria-label="Mais"
          aria-expanded={menuOpen}
          aria-controls="menu-principal"
          onClick={toggleMenu}
        >
          <Icon name={menuOpen ? "x" : "menu"} size={22} />
          <span>Mais</span>
        </button>
      </nav>
    </div>
  );
}
