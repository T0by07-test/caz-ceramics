import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/integrations/supabase/client";
import { formatLongDate, formatTimeRange, toIsoDate } from "@/lib/calendar";
import { formatSlot } from "@/lib/members";
import { useAuth } from "@/lib/auth";
import { useClassesInRange, type ClassWithCount } from "@/hooks/useClassesInRange";
import {
  calendarSearchSchema,
  parseReference,
  rangeForView,
  shiftReference,
  type CalendarView,
  type CalendarSearch,
} from "@/lib/calendar-view";
import { CalendarHeader } from "@/components/calendar/CalendarHeader";
import { CalendarBoard } from "@/components/calendar/CalendarBoard";
import { useWorkshops, WorkshopDialog, WorkshopList, type Workshop } from "@/components/admin/Workshops";
import { VouchersSection } from "@/components/admin/Vouchers";
import { FiringsSection } from "@/components/admin/Firings";
import { UpcomingClassesCarousel } from "@/components/calendar/UpcomingClassesCarousel";
import { ADMIN_WORKSHOP_LIST_END_ISO } from "@/lib/workshops";

export const Route = createFileRoute("/admin/clases")({
  head: () => ({ meta: [
    { title: "Clases, talleres y cocciones | Cazú Ceramics" },
    { name: "description", content: "Calendario y gestión privada de clases, talleres, vouchers y cocciones de Cazú Ceramics." },
    { property: "og:title", content: "Clases, talleres y cocciones | Cazú Ceramics" },
    { property: "og:description", content: "Gestión del estudio Cazú Ceramics: clases, talleres y registro de cocciones." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  validateSearch: (search) => calendarSearchSchema.parse(search),
  component: AdminClassesPage,
});

type ClassStatus = "scheduled" | "auto_cancelled" | "cancelled_by_admin" | "cancelled";

function AdminClassesPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { user, role } = useAuth();
  const view: CalendarView = search.view ?? "month";
  const reference = useMemo(() => parseReference(search.date), [search.date]);
  const range = useMemo(() => rangeForView(view, reference), [view, reference]);
  const [onlyMine, setOnlyMine] = useState(role === "instructora");
  const [onlyPending, setOnlyPending] = useState(false);

  const setView = (v: CalendarView) =>
    navigate({ search: (prev: CalendarSearch) => ({ ...prev, view: v }) });
  const shift = (dir: -1 | 1) =>
    navigate({
      search: (prev: CalendarSearch) => ({
        ...prev,
        date: toIsoDate(shiftReference(view, reference, dir)),
      }),
    });
  const goToday = () =>
    navigate({ search: (prev: CalendarSearch) => ({ ...prev, date: toIsoDate(new Date()) }) });

  const [selected, setSelected] = useState<ClassWithCount | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<ClassWithCount | null>(null);
  const { classes, loading, refresh } = useClassesInRange(range, "admin");
  const isAdmin = role === "admin";
  // Fetch through the later of the list cut-off and the visible month, so
  // workshops after the cut-off still show in their calendar month.
  const workshopsEndIso =
    range.endIso > ADMIN_WORKSHOP_LIST_END_ISO ? range.endIso : ADMIN_WORKSHOP_LIST_END_ISO;
  const { workshops, refresh: refreshWorkshops } = useWorkshops({ endIso: workshopsEndIso }, isAdmin);
  const calendarWorkshops = useMemo(
    () => workshops.filter((workshop) => workshop.date >= range.startIso && workshop.date <= range.endIso),
    [workshops, range],
  );
  const [wsOpen, setWsOpen] = useState(false);
  const [wsEditing, setWsEditing] = useState<Workshop | null>(null);

  const visibleClasses = useMemo(
    () =>
      onlyMine && role === "instructora" && user
        ? classes.filter((c) => c.instructor_id === user.id)
        : classes,
    [classes, onlyMine, role, user],
  );

  // Keep "selected" in sync if the underlying class changes (capacity / status updates).
  useEffect(() => {
    if (!selected) return;
    const fresh = classes.find((c) => c.id === selected.id);
    if (fresh && fresh !== selected) setSelected(fresh);
  }, [classes, selected]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <span className="text-label">Administración</span>
          <h1 className="text-h1 mt-1">Clases del mes</h1>
          <p className="text-body mt-2 text-muted-foreground">
            Crea, edita o bloquea horarios. Los cambios se reflejan en tiempo real.
          </p>
        </div>
        {role === "admin" ? (
          <Button
            onClick={() => setCreateOpen(true)}
            size="lg"
            className="w-full gap-2 sm:w-auto sm:shrink-0"
          >
            <Plus className="h-4 w-4" /> Crear clase
          </Button>
        ) : null}

      </div>

      <UpcomingClassesCarousel
        instructorId={role === "instructora" ? (user?.id ?? null) : null}
        hideCancelled={role === "instructora"}
        onlyPending={onlyPending}
      />

      <CalendarHeader
        view={view}
        reference={reference}
        onPrev={() => shift(-1)}
        onNext={() => shift(1)}
        onToday={goToday}
        onViewChange={setView}
      />

      <div className="flex flex-wrap items-center gap-4">
        {role === "instructora" ? (
          <div className="flex items-center gap-2">
            <Switch
              id="only-mine"
              checked={onlyMine}
              onCheckedChange={setOnlyMine}
              aria-label="Mostrar solo mis clases"
            />
            <Label htmlFor="only-mine" className="cursor-pointer">
              Mis clases
            </Label>
          </div>
        ) : null}
        <div className="flex items-center gap-2">
          <Switch
            id="only-pending"
            checked={onlyPending}
            onCheckedChange={setOnlyPending}
            aria-label="Mostrar solo alumnas con pago pendiente"
          />
          <Label htmlFor="only-pending" className="cursor-pointer">
            Solo pendientes de pago
          </Label>
        </div>
      </div>

      <CalendarBoard
        view={view}
        reference={reference}
        classes={visibleClasses}
        loading={loading}
        onSelectClass={setSelected}
        workshops={isAdmin ? calendarWorkshops : undefined}
        onSelectWorkshop={(w) => {
          setWsEditing(w);
          setWsOpen(true);
        }}
      />

      {isAdmin ? (
        <>
          <WorkshopList
            workshops={workshops}
            onChanged={() => void refreshWorkshops()}
            onSelect={(w) => {
              setWsEditing(w);
              setWsOpen(true);
            }}
            onCreate={() => {
              setWsEditing(null);
              setWsOpen(true);
            }}
          />
          <WorkshopDialog
            open={wsOpen}
            workshop={wsEditing}
            defaultDate={toIsoDate(reference)}
            onOpenChange={setWsOpen}
            onSaved={() => {
              setWsOpen(false);
              void refreshWorkshops();
            }}
          />
          <VouchersSection />
          <FiringsSection />
        </>
      ) : null}

      <ClassFormDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        mode="create"
        defaultDate={toIsoDate(reference)}
        onSaved={() => {
          setCreateOpen(false);
          void refresh();
        }}
      />

      <ClassFormDialog
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        mode="edit"
        cls={editing}
        onSaved={() => {
          setEditing(null);
          void refresh();
        }}
      />

      <AdminClassDrawer
        cls={selected}
        onOpenChange={(open) => !open && setSelected(null)}
        onEdit={() => {
          if (selected) setEditing(selected);
          setSelected(null);
        }}
        onBlocked={() => void refresh()}
      />
    </div>
  );
}

/* --------------------------- Dialog: create/edit --------------------------- */

function ClassFormDialog({
  open,
  onOpenChange,
  mode,
  cls,
  defaultDate,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "edit";
  cls?: ClassWithCount | null;
  defaultDate?: string;
  onSaved: () => void;
}) {
  const [date, setDate] = useState("");
  const [startTime, setStartTime] = useState("18:30");
  const [endTime, setEndTime] = useState("20:30");
  const [capacityMax, setCapacityMax] = useState(7);
  const [status, setStatus] = useState<ClassStatus>("scheduled");
  const [instructorId, setInstructorId] = useState("");
  const [instructoras, setInstructoras] = useState<
    { id: string; name: string | null; surname: string | null; email: string | null }[]
  >([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (mode === "edit" && cls) {
      setDate(cls.date);
      setStartTime(cls.start_time.slice(0, 5));
      setEndTime(cls.end_time.slice(0, 5));
      setCapacityMax(cls.capacity_max);
      setStatus(cls.status);
      setInstructorId(cls.instructor_id ?? "");
    } else if (mode === "create") {
      setDate(defaultDate ?? toIsoDate(new Date()));
      setStartTime("18:30");
      setEndTime("20:30");
      setCapacityMax(7);
      setStatus("scheduled");
      setInstructorId("");
    }
  }, [open, mode, cls, defaultDate]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      const { data } = await supabase
        .from("profiles")
        .select("id, name, surname, email")
        .eq("role", "instructora")
        .order("name", { ascending: true });
      if (cancelled) return;
      const list = (data ?? []) as typeof instructoras;
      setInstructoras(list);
      // Some classes only carry the free-text `teacher` shown on the calendar
      // chip (e.g. "Cande"), with no matching instructor_id yet. Pre-select the
      // picker from that name so it reflects what the calendar already shows.
      if (mode === "edit" && cls && !cls.instructor_id && cls.teacher) {
        const match = list.find((i) => i.name?.trim() === cls.teacher?.trim());
        if (match) setInstructorId(match.id);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, mode, cls]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (endTime <= startTime) {
      toast.error("La hora de fin debe ser posterior a la de inicio");
      return;
    }
    // The calendar chip shows classes.teacher (e.g. "Cande"), not instructor_id,
    // so keep both in sync from whichever instructora is picked here.
    const teacher = instructorId
      ? (instructoras.find((i) => i.id === instructorId)?.name?.trim() ?? null)
      : null;
    setSubmitting(true);
    if (mode === "create") {
      const { error } = await supabase.from("classes").insert({
        date,
        start_time: startTime,
        end_time: endTime,
        capacity_max: capacityMax,
        status,
        instructor_id: instructorId || null,
        teacher,
      });
      setSubmitting(false);
      if (error) {
        toast.error("No se pudo crear la clase", { description: error.message });
        return;
      }
      toast.success("Clase creada");
      onSaved();
    } else if (mode === "edit" && cls) {
      const { error } = await supabase
        .from("classes")
        .update({
          date,
          start_time: startTime,
          end_time: endTime,
          capacity_max: capacityMax,
          status,
          instructor_id: instructorId || null,
          teacher,
        })
        .eq("id", cls.id);
      setSubmitting(false);
      if (error) {
        toast.error("No se pudo actualizar", { description: error.message });
        return;
      }
      toast.success("Clase actualizada");
      onSaved();
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{mode === "create" ? "Crear clase" : "Editar clase"}</DialogTitle>
          <DialogDescription>
            Define el horario y la capacidad. Los cambios son inmediatos.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="date">Fecha</Label>
            <Input
              id="date"
              type="date"
              required
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-2">
              <Label htmlFor="start">Inicio</Label>
              <Input
                id="start"
                type="time"
                required
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="end">Fin</Label>
              <Input
                id="end"
                type="time"
                required
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
              />
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="cap_max">Capacidad máxima</Label>
            <Input
              id="cap_max"
              type="number"
              min={1}
              required
              value={capacityMax}
              onChange={(e) => setCapacityMax(Number(e.target.value))}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="instructor">Instructora</Label>
            <Select
              value={instructorId || "none"}
              onValueChange={(v) => setInstructorId(v === "none" ? "" : v)}
            >
              <SelectTrigger id="instructor">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Sin instructora</SelectItem>
                {instructoras.map((i) => (
                  <SelectItem key={i.id} value={i.id}>
                    {i.name?.trim() || i.surname?.trim() || i.email || "Instructora"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {mode === "edit" && (
            <div className="flex flex-col gap-2">
              <Label htmlFor="status">Estado</Label>
              <Select value={status} onValueChange={(v) => setStatus(v as ClassStatus)}>
                <SelectTrigger id="status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="scheduled">Programada</SelectItem>
                  <SelectItem value="cancelled_by_admin">
                    Horario bloqueado (mantiene reservas)
                  </SelectItem>
                  <SelectItem value="auto_cancelled" disabled>
                    Auto-cancelada
                  </SelectItem>
                  <SelectItem value="cancelled" disabled>
                    Cancelada por el estudio (usa «Cancelar clase»)
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? "Guardando…" : mode === "create" ? "Crear" : "Guardar"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------------- Drawer: detail + booked students ------------------- */

type BookedStudent = {
  id: string;
  status: string;
  source: string;
  guests: number | null;
  guest_names: string[] | null;
  profiles: {
    name: string | null;
    surname: string | null;
    email: string | null;
    profile_tags: { tags: { id: string; name: string } | null }[] | null;
    recurring_slots: { id: string; weekday: number; start_time: string }[] | null;
  } | null;
};

function AdminClassDrawer({
  cls,
  onOpenChange,
  onEdit,
  onBlocked,
}: {
  cls: ClassWithCount | null;
  onOpenChange: (open: boolean) => void;
  onEdit: () => void;
  onBlocked: () => void;
}) {
  const open = cls !== null;
  const classId = cls?.id ?? null;
  const [students, setStudents] = useState<BookedStudent[]>([]);
  const [visitors, setVisitors] = useState<{ id: string; client_name: string | null; attendees: number | null }[]>([]);
  const [loadingStudents, setLoadingStudents] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const isPast = cls
    ? new Date(`${cls.date}T${cls.start_time}`).getTime() < Date.now()
    : false;
  // Bookings currently being toggled, to disable their switch while the RPC runs.
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const [removing, setRemoving] = useState<BookedStudent | null>(null);
  const [removingSubmitting, setRemovingSubmitting] = useState(false);

  const loadStudents = useCallback(async () => {
    if (!classId) {
      setStudents([]);
      setVisitors([]);
      return;
    }
    setLoadingStudents(true);
    const { data: visitorRows } = await supabase.from("workshops")
      .select("id, client_name, attendees").eq("class_id", classId);
    setVisitors(visitorRows ?? []);
    const { data, error } = await supabase
      .from("bookings")
      .select(
        "id, status, source, guests, guest_names, profiles:student_id ( name, surname, email, profile_tags(tags(id,name)), recurring_slots(id,weekday,start_time) )",
      )
      .eq("class_id", classId)
      .in("status", ["reserved", "confirmed", "attended"]);
    if (error) {
      toast.error("No se pudieron cargar las alumnas", { description: error.message });
      setStudents([]);
    } else {
      setStudents((data ?? []) as unknown as BookedStudent[]);
    }
    setLoadingStudents(false);
  }, [classId]);

  useEffect(() => {
    if (!classId) {
      setStudents([]);
      return;
    }
    void loadStudents();
  }, [classId, loadStudents]);

  // Realtime: keep the attendance list in sync with the rest of the admin views.
  useEffect(() => {
    if (!classId) return;
    const channel = supabase
      .channel(`admin-class-bookings-${classId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "bookings", filter: `class_id=eq.${classId}` },
        () => void loadStudents(),
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [classId, loadStudents]);

  const handleToggleAttendance = async (booking: BookedStudent, present: boolean) => {
    setPendingIds((prev) => new Set(prev).add(booking.id));
    // Optimistic update so the switch reflects intent immediately.
    setStudents((prev) =>
      prev.map((s) =>
        s.id === booking.id ? { ...s, status: present ? "attended" : "confirmed" } : s,
      ),
    );
    // `mark_attendance` is added by a migration that may not yet be reflected in
    // the generated Supabase types; cast keeps the call shape exact and compiling.
    const { error } = await (
      supabase.rpc as unknown as (
        fn: "mark_attendance",
        args: { p_booking_id: string; p_status: "attended" | "confirmed" },
      ) => Promise<{ error: { message: string } | null }>
    )("mark_attendance", {
      p_booking_id: booking.id,
      p_status: present ? "attended" : "confirmed",
    });
    setPendingIds((prev) => {
      const next = new Set(prev);
      next.delete(booking.id);
      return next;
    });
    if (error) {
      toast.error("No se pudo actualizar la asistencia", { description: error.message });
      // Revert by reloading the authoritative state.
      void loadStudents();
      return;
    }
    toast.success(present ? "Marcada como asistió" : "Asistencia anulada");
    void loadStudents();
  };

  const handleBlock = async () => {
    if (!cls) return;
    setBlocking(true);
    const { error } = await supabase
      .from("classes")
      .update({ status: "cancelled_by_admin" })
      .eq("id", cls.id);
    setBlocking(false);
    if (error) {
      toast.error("No se pudo bloquear", { description: error.message });
      return;
    }
    toast.success("Horario bloqueado");
    onBlocked();
    onOpenChange(false);
  };

  const handleCancelClass = async () => {
    if (!cls) return;
    setCancelling(true);
    const { data, error } = await (
      supabase.rpc as unknown as (
        fn: string,
        args: Record<string, unknown>,
      ) => Promise<{ data: number | null; error: { message: string; hint?: string } | null }>
    )("admin_cancel_class", { p_class_id: cls.id });
    setCancelling(false);
    if (error) {
      const msg = error.message.includes("CLASS_IN_PAST")
        ? "No se pueden cancelar clases que ya han empezado o pasado."
        : error.message.includes("NOT_ADMIN")
          ? "No tienes permiso para cancelar clases."
          : error.message;
      toast.error("No se pudo cancelar la clase", { description: msg });
      return;
    }
    setConfirmCancel(false);
    toast.success("Clase cancelada", {
      description: `${data ?? 0} reserva(s) cancelada(s) con recuperación.`,
    });
    onBlocked();
    onOpenChange(false);
  };

  const handleRemoveStudent = async () => {
    if (!removing) return;
    setRemovingSubmitting(true);
    const { error } = await (
      supabase.rpc as unknown as (
        fn: string,
        args: Record<string, unknown>,
      ) => Promise<{ error: { message: string } | null }>
    )("admin_remove_booking", {
      p_booking_id: removing.id,
    });
    setRemovingSubmitting(false);
    if (error) {
      toast.error("No se pudo eliminar a la alumna", { description: error.message });
      return;
    }
    toast.success("Alumna eliminada de la clase");
    setRemoving(null);
    void loadStudents();
  };

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="right" className="w-full sm:max-w-md">
          <SheetHeader>
            <SheetTitle className="capitalize">{cls ? formatLongDate(cls.date) : ""}</SheetTitle>
            <SheetDescription>
              {cls ? formatTimeRange(cls.start_time, cls.end_time) : ""}
            </SheetDescription>
          </SheetHeader>
          {cls ? (
            <div className="flex flex-col mt-6 gap-6 px-4">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={cls.status === "scheduled" ? "secondary" : "destructive"}>
                  {statusLabel(cls.status)}
                </Badge>
                <Badge variant="outline">
                  {cls.booked_count}/{cls.capacity_max} reservadas
                </Badge>
              </div>

              <div>
                <h4 className="text-label mb-2 uppercase">Alumnas inscritas</h4>
                {loadingStudents ? (
                  <p className="text-sm text-muted-foreground">Cargando…</p>
                ) : students.length === 0 && visitors.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Aún no hay alumnas inscritas.</p>
                ) : (
                  <ul className="divide-y divide-border rounded-lg border border-border">
                    {visitors.map((visitor) => (
                      <li key={visitor.id} className="px-3 py-2">
                        <div className="text-sm font-medium">{visitor.client_name}</div>
                        <div className="text-xs text-muted-foreground">{visitor.attendees} personas · Sin cuenta</div>
                      </li>
                    ))}
                    {students.map((s) => {
                      const present = s.status === "attended";
                      const switchId = `attendance-${s.id}`;
                      const tags = (s.profiles?.profile_tags ?? [])
                        .map((pt) => pt.tags)
                        .filter((t): t is { id: string; name: string } => t !== null);
                      const firstSlot = (s.profiles?.recurring_slots ?? [])[0];
                      return (
                        <li
                          key={s.id}
                          className="flex items-center justify-between gap-3 px-3 py-2"
                        >
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium">
                              {[s.profiles?.name, s.profiles?.surname].filter(Boolean).join(" ") ||
                                s.profiles?.email ||
                                "Alumna"}
                            </div>
                            <div className="truncate text-xs text-muted-foreground">
                              {s.profiles?.email}
                            </div>
                            {firstSlot ? (
                              <div className="text-xs text-muted-foreground">
                                {formatSlot(firstSlot.weekday, firstSlot.start_time)}
                              </div>
                            ) : null}
                            {(s.guests ?? 0) > 0 ? (
                              <div className="text-xs text-foreground">
                                +{s.guests} acompañante{(s.guests ?? 0) > 1 ? "s" : ""}
                                {(s.guest_names ?? []).filter(Boolean).length > 0
                                  ? `: ${(s.guest_names ?? []).filter(Boolean).join(", ")}`
                                  : ""}
                              </div>
                            ) : null}
                            {tags.length > 0 ? (
                              <div className="mt-1 flex flex-wrap gap-1">
                                {tags.map((t) => (
                                  <Badge key={t.id} variant="secondary">
                                    {t.name}
                                  </Badge>
                                ))}
                              </div>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <Label htmlFor={switchId} className="text-xs text-muted-foreground">
                              {present ? "Asistió" : "Asistencia"}
                            </Label>
                            <Switch
                              id={switchId}
                              checked={present}
                              disabled={pendingIds.has(s.id)}
                              onCheckedChange={(checked) => void handleToggleAttendance(s, checked)}
                              aria-label={`Marcar asistencia de ${
                                [s.profiles?.name, s.profiles?.surname].filter(Boolean).join(" ") ||
                                s.profiles?.email ||
                                "alumna"
                              }`}
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-muted-foreground hover:text-destructive"
                              onClick={() => setRemoving(s)}
                              aria-label={`Eliminar a ${
                                [s.profiles?.name, s.profiles?.surname].filter(Boolean).join(" ") ||
                                s.profiles?.email ||
                                "alumna"
                              } de la clase`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="flex flex-col gap-2 pt-2 sm:flex-row sm:flex-wrap">
                <Button variant="secondary" className="flex-1" onClick={onEdit}>
                  Editar clase
                </Button>
                <Button
                  variant="outline"
                  className="flex-1"
                  onClick={handleBlock}
                  disabled={blocking || cls.status !== "scheduled"}
                  title="Cierra el horario para nuevas reservas sin cancelar las existentes"
                >
                  {cls.status === "cancelled_by_admin" ? "Horario ya bloqueado" : "Bloquear horario"}
                </Button>
                {(cls.status === "scheduled" || cls.status === "cancelled_by_admin") && !isPast ? (
                  <Button
                    variant="destructive"
                    className="flex-1"
                    onClick={() => setConfirmCancel(true)}
                  >
                    Cancelar clase
                  </Button>
                ) : null}
              </div>
              <p className="-mt-4 text-xs text-muted-foreground">
                «Bloquear horario» solo cierra nuevas reservas. «Cancelar clase» cancela las
                reservas existentes y da recuperaciones.
              </p>
            </div>
          ) : null}
        </SheetContent>
      </Sheet>

      <AlertDialog open={removing !== null} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Eliminar de la clase</AlertDialogTitle>
            <AlertDialogDescription>
              {removing
                ? `${
                    [removing.profiles?.name, removing.profiles?.surname]
                      .filter(Boolean)
                      .join(" ") ||
                    removing.profiles?.email ||
                    "Esta alumna"
                  } dejará de estar inscrita en esta clase y su plaza quedará libre.`
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removingSubmitting}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void handleRemoveStudent()}
              disabled={removingSubmitting}
            >
              {removingSubmitting ? "Eliminando…" : "Eliminar"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmCancel} onOpenChange={(o) => !cancelling && setConfirmCancel(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Cancelar esta clase?</AlertDialogTitle>
            <AlertDialogDescription>
              Se cancelarán todas las reservas de esta clase. Cada alumna recibirá una recuperación
              para usar dentro del mismo mes, se anularán los cobros en efectivo pendientes y se
              les avisará. Los pagos ya cobrados no se tocan. Esto no se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancelling}>Volver</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void handleCancelClass();
              }}
              disabled={cancelling}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {cancelling ? "Cancelando…" : "Sí, cancelar clase"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function statusLabel(s: ClassStatus): string {
  if (s === "scheduled") return "Programada";
  if (s === "cancelled_by_admin") return "Horario bloqueado";
  if (s === "cancelled") return "Cancelada por el estudio";
  return "Auto-cancelada";
}
