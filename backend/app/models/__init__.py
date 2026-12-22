"""Modelos SQLAlchemy. Importar este pacote garante que todas as tabelas
estão registadas em `Base.metadata` antes de `create_all`/Alembic correrem.
"""
from app.models.project_material_group import ProjectMaterialGroupStatus  # noqa: F401
from app.models.appearance import UserAppearancePreference  # noqa: F401
from app.models.entity_color import EntityColor  # noqa: F401
from app.models.profile_photo import UserProfilePhoto  # noqa: F401
from app.models.pv_layout import ProjectPvLayout, ProjectPvLayoutRecord  # noqa: F401
from app.models.app_credential import AppCredential, AppCredentialHistory  # noqa: F401
from app.models.client_report import ClientReportConfig, ClientReportSend  # noqa: F401
from app.models.absence import Absence  # noqa: F401
from app.models.holiday import Holiday  # noqa: F401
from app.models.vacation_balance import VacationYearBalance  # noqa: F401
from app.models.installer_worker import InstallerWorker, InstallerWorkerTraining  # noqa: F401
from app.models.goal_chart import GoalChart, PerformanceDashboard  # noqa: F401
from app.models.ai import AiAuditLog  # noqa: F401
from app.models.calendar import CalendarEvent, CalendarEventAudit, CalendarEventSeries, Visit  # noqa: F401
from app.models.cable_designs import (  # noqa: F401
    CableDesign,
    CableDesignHistory,
    CableDesignRevision,
)
from app.models.cost import CostLine  # noqa: F401
from app.models.document import Document, Photo  # noqa: F401
from app.models.form import FormResponse, FormTemplate  # noqa: F401
from app.models.identity import (  # noqa: F401
    AuthAuditLog,
    Permission,
    Role,
    RolePermission,
    User,
    UserRole,
)
from app.models.imports import (  # noqa: F401
    FieldImportBatch,
    FieldImportConflict,
    FieldImportRecord,
    SurplusContract,
)
from app.models.installer import Installer, InstallerTeam  # noqa: F401
from app.models.installer_access import (  # noqa: F401
    InstallerAccessMembership,
    InstallerAccessMembershipHistory,
)
from app.models.inventory import (  # noqa: F401
    InventoryCatalogHistory,
    InventoryCategory,
    InventoryItem,
    InventoryLocation,
    InventoryMovement,
    MaterialRequest,
    MaterialRequestHistory,
    MaterialRequestItem,
    ProjectMaterialRequirement,
)
from app.models.map_ops import PickupPoint, ProjectIssue  # noqa: F401
from app.models.migration import (  # noqa: F401
    ImportBatch,
    PersonReconciliationItem,
    StagingProjectRecord,
)
from app.models.notification import Notification  # noqa: F401
from app.models.process_alerts import ProcessStageSubscription  # noqa: F401
from app.models.people import Person  # noqa: F401
from app.models.planning import UserPlanningPreference  # noqa: F401
from app.models.works_preferences import UserWorksPreference  # noqa: F401
from app.models.works_saved_views import WorksCalendarSavedView  # noqa: F401
from app.models.user_requests import UserRequest, UserRequestMessage  # noqa: F401
from app.models.performance import GoalPeriod, GoalPeriodHistory  # noqa: F401
from app.models.project import (  # noqa: F401
    Project,
    ProjectExternalId,
    ProjectHistory,
    ProjectStageProgress,
    ProjectSubtaskProgress,
    ProjectTeamAssignment,
)
from app.models.project_payments import ProjectPaymentMilestone  # noqa: F401
from app.models.project_costs import ProjectActualCost, ProjectCostEstimate, ProjectPaymentTerms, ProjectSalePrice  # noqa: F401
from app.models.safety_sheet import (
    ProjectSafetySheet,
    ProjectSafetySheetHistory,
    ProjectSafetySheetWorker,
)  # noqa: F401
from app.models.project_data import (
    ProjectCommunicationData,
    ProjectDataHistory,
    ProjectInstallationData,
    ProjectLicensingData,
    ProjectPortalCredential,
    ProjectSurplusContract,
)
from app.models.project_list_views import (  # noqa: F401
    ProjectListView,
    UserProjectListPreference,
)
from app.models.supplier import Supplier, SupplierContact, SupplierMaterialType  # noqa: F401
from app.models.task import Task, TaskHistory  # noqa: F401
from app.models.task_list_views import TaskListView, UserTaskListPreference  # noqa: F401
from app.models.time_bank import (  # noqa: F401
    TimeBankAdjustment,
    TimeBankAudit,
    TimeBankEntry,
    TimeBankImportBatch,
)
from app.models.workflow import (  # noqa: F401
    Phase,
    SupportDelegation,
    WorkflowStage,
    WorkflowSubtask,
)
