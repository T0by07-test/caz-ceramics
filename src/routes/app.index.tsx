import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { BadgeCheck, Banknote, CreditCard, RotateCcw, X } from "lucide-react";
import {
  
  capacityDotClass,
  capacityLabel,
  capacityLevel,
  formatLongDate,
  formatTimeRange,
  isPastClass,
  toIsoDate,
} from "@/lib/calendar";
import { useClassesInRange, type ClassWithCount } from "@/hooks/useClassesInRange";
import { useMyBookedClassIds } from "@/hooks/useMyBookedClassIds";
import { useMyPlan } from "@/hooks/useMyPlan";
import { useMyMakeups } from "@/hooks/useMyMakeups";
import { bookClass, bookMakeup } from "@/lib/booking";
import { billingMonthKey, formatEuros } from "@/lib/pricing";
import { useSelectionQuoteBreakdown } from "@/hooks/useSelectionQuote";
import { MonthlyPriceBreakdown } from "@/components/MonthlyPriceBreakdown";
import { Input } from "@/components/ui/input";

import { studioClosureFor } from "@/lib/closures";
import { joinWaitlist } from "@/lib/waitlist";
import { createDropInCheckout } from "@/lib/checkout";
import { StripeCheckoutDialog } from "@/components/StripeCheckoutDialog";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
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

export const Route = createFileRoute("/app/")({
  head: () => ({ meta: [
    { title: "Calendario de clases | Cazú Ceramics" },
    { name: "description", content: "Reserva tus clases en Cazú Ceramics y consulta el importe de cada mes." },
    { property: "og:title", content: "Calendario de clases | Cazú Ceramics" },
    { property: "og:description", content: "Selecciona tus clases y consulta el importe por mes." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  validateSearch: (search) => calendarSearchSchema.parse(search),
  component: CalendarioPage,
});

function CalendarioPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const view: CalendarView = search.view ?? "month";
  // An unparameterised visit lands on the current month (September at launch);
  // ?date= (and "Hoy") still win.
  const reference = useMemo(
    () => (search.date ? parseReference(search.date) : new Date()),
    [search.date],
  );
  const range = useMemo(() => rangeForView(view, reference), [view, reference]);

  const [full, setFull] = useState<ClassWithCount | null>(null);
  const [selection, setSelection] = useState<Map<string, ClassWithCount>>(new Map());
  const selectedIds = useMemo(() => new Set(selection.keys()), [selection]);
  // Companions (+1 / +2) applied to every selected class of this booking.
  const [guests, setGuests] = useState(0);
  const [guestNames, setGuestNames] = useState<string[]>(["", ""]);
  const [submitting, setSubmitting] = useState(false);
  const [pendingPaymentClasses, setPendingPaymentClasses] = useState<ClassWithCount[]>([]);
  const { classes, loading, refresh } = useClassesInRange(range, "student");
  const { bookedClassIds, refresh: refreshMyBookings } = useMyBookedClassIds();

  const selectedClasses = useMemo(
    () => [...selection.values()].map((c) => classes.find((current) => current.id === c.id) ?? c),
    [classes, selection],
  );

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

  const handleSelectClass = (c: ClassWithCount) => {
    if (c.status !== "scheduled") return;
    if (isPastClass(c.date, c.start_time)) {
      toast.error("Esa clase ya ha pasado", {
        description: "Solo puedes reservar clases que aún no han empezado.",
      });
      return;
    }
    const closure = studioClosureFor(c.date);
    if (closure) {
      toast.error("Esa semana el estudio está cerrado", { description: closure.label });
      return;
    }
    if (bookedClassIds.has(c.id)) {
      toast.info("Ya tienes esta clase reservada", {
        description: "Puedes verla en «Mis reservas».",
      });
      return;
    }
    // Companions take up seats too, so a +1/+2 needs that many free places.
    if (c.booked_count + 1 + guests > c.capacity_max) {
      setFull(c);
      return;
    }
    setSelection((prev) => {
      const next = new Map(prev);
      if (next.has(c.id)) next.delete(c.id);
      else next.set(c.id, c);
      return next;
    });
  };

  const handleConfirm = async () => {
    const tooFull = selectedClasses.find((c) => c.booked_count + 1 + guests > c.capacity_max);
    if (tooFull) {
      toast.error("No hay plazas para tus acompañantes", {
        description: `${formatLongDate(tooFull.date)} · ${formatTimeRange(tooFull.start_time, tooFull.end_time)}`,
      });
      return;
    }
    if (selectedClasses.length === 0) return;
    setSubmitting(true);
    const ordered = [...selectedClasses].sort((a, b) =>
      `${a.date}${a.start_time}`.localeCompare(`${b.date}${b.start_time}`),
    );

    setSubmitting(false);
    setSelection(new Map());
    setPendingPaymentClasses(ordered);
  };

  return (
    <div className="flex flex-col gap-6 pb-24">
      <div>
        <h1 className="text-h1">Calendario</h1>
        <p className="text-body mt-2 hidden text-muted-foreground sm:block">
          Toca las clases a las que quieras venir y elige cómo pagar para reservar.
        </p>
      </div>

      <CalendarHeader
        view={view}
        reference={reference}
        onPrev={() => shift(-1)}
        onNext={() => shift(1)}
        onToday={goToday}
        onViewChange={setView}
        rightSlot={
          <div className="hidden items-center gap-3 text-xs text-muted-foreground sm:flex">
            <Legend />
          </div>
        }
      />

      <CalendarBoard
        view={view}
        reference={reference}
        classes={classes}
        loading={loading}
        onSelectClass={handleSelectClass}
        selectedIds={selectedIds}
        disablePast
      />

      <div className="flex items-center gap-3 text-xs text-muted-foreground sm:hidden">
        <Legend />
      </div>

      {selectedClasses.length > 0 ? (
        <SelectionBar
          classes={selectedClasses}
          submitting={submitting}
          guests={guests}
          guestNames={guestNames}
          onGuestsChange={setGuests}
          onGuestNameChange={(i, value) =>
            setGuestNames((prev) => prev.map((n, idx) => (idx === i ? value : n)))
          }
          onClear={() => setSelection(new Map())}
          onConfirm={() => void handleConfirm()}
        />
      ) : null}

      <WaitlistSheet cls={full} onOpenChange={(open) => !open && setFull(null)} />

      <DropInPaymentFlow
        classes={pendingPaymentClasses}
        guests={guests}
        guestNames={guestNames.slice(0, guests).map((n) => n.trim())}
        onClose={() => {
          setPendingPaymentClasses([]);
          setGuests(0);
          setGuestNames(["", ""]);
          void refresh();
          void refreshMyBookings();
        }}
      />
    </div>
  );
}

function SelectionBar({
  classes,
  submitting,
  guests,
  guestNames,
  onGuestsChange,
  onGuestNameChange,
  onClear,
  onConfirm,
}: {
  classes: ClassWithCount[];
  submitting: boolean;
  guests: number;
  guestNames: string[];
  onGuestsChange: (n: number) => void;
  onGuestNameChange: (index: number, value: string) => void;
  onClear: () => void;
  onConfirm: () => void;
}) {
  const count = classes.length;
  const priceRows = useSelectionQuoteBreakdown(classes, guests);
  const totalLabel = formatEuros(priceRows.reduce((sum, row) => sum + row.cents, 0));
  return (
    <div className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur sm:px-8">
      <div className="mx-auto flex max-w-5xl flex-col gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[15px] text-foreground">
              {count === 1 ? "1 clase seleccionada" : `${count} clases seleccionadas`}
              {guests > 0 ? ` · ${guests === 1 ? "+1 acompañante" : "+2 acompañantes"}` : ""}
              {` · ${totalLabel}`}
            </div>
            <div className="truncate text-sm text-muted-foreground">
              {classes
                .map(
                  (c) => `${formatLongDate(c.date)} · ${formatTimeRange(c.start_time, c.end_time)}`,
                )
                .join(" · ")}
            </div>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Quitar selección"
            onClick={onClear}
            className="-mr-2 shrink-0 sm:mr-0"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <MonthlyPriceBreakdown rows={priceRows} classes={classes} />
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-6">
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">¿Vienes acompañada?</span>
            {[0, 1, 2].map((n) => (
              <Button
                key={n}
                type="button"
                size="sm"
                variant={guests === n ? "default" : "secondary"}
                onClick={() => onGuestsChange(n)}
              >
                {n === 0 ? "Solo yo" : `+${n}`}
              </Button>
            ))}
          </div>
          {guests > 0 ? (
            <div className="flex flex-1 flex-col gap-2 sm:flex-row">
              {Array.from({ length: guests }).map((_, i) => (
                <Input
                  key={i}
                  value={guestNames[i] ?? ""}
                  onChange={(e) => onGuestNameChange(i, e.target.value)}
                  placeholder={`Nombre acompañante ${i + 1} (opcional)`}
                  className="sm:max-w-[220px]"
                />
              ))}
            </div>
          ) : null}
          <Button
            onClick={onConfirm}
            disabled={submitting}
            className="w-full shrink-0 px-6 py-3 sm:ml-auto sm:w-auto sm:px-8 sm:py-4"
          >
            {submitting ? "Preparando…" : `Elegir pago · ${totalLabel}`}
          </Button>
        </div>
      </div>
    </div>
  );
}

function Legend() {
  return (
    <>
      <span className="inline-flex items-center gap-1.5">
        <span className="h-2 w-2 rounded-full bg-success" /> Disponible
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="h-2 w-2 rounded-full bg-warning" /> Casi completa
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="h-2 w-2 rounded-full bg-destructive" /> Completa
      </span>
    </>
  );
}

function WaitlistSheet({
  cls,
  onOpenChange,
}: {
  cls: ClassWithCount | null;
  onOpenChange: (open: boolean) => void;
}) {
  const open = cls !== null;
  const level = cls ? capacityLevel(cls.booked_count, cls.capacity_max) : "available";
  const { user } = useAuth();
  const [waitlistCount, setWaitlistCount] = useState(0);
  const [myWaitlistId, setMyWaitlistId] = useState<string | null>(null);
  const [joiningWl, setJoiningWl] = useState(false);

  useEffect(() => {
    if (!cls) {
      setWaitlistCount(0);
      setMyWaitlistId(null);
      return;
    }
    let cancelled = false;
    const load = async () => {
      const { data: rows, error } = await supabase
        .from("waitlist")
        .select("id, student_id")
        .eq("class_id", cls.id);
      if (cancelled || error) return;
      setWaitlistCount(rows?.length ?? 0);
      const mine = user ? rows?.find((r) => r.student_id === user.id) : null;
      setMyWaitlistId(mine?.id ?? null);
    };
    void load();
    const ch = supabase
      .channel(`waitlist-${cls.id}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "waitlist", filter: `class_id=eq.${cls.id}` },
        () => void load(),
      )
      .subscribe();
    return () => {
      cancelled = true;
      void supabase.removeChannel(ch);
    };
  }, [cls, user]);

  const handleJoinWaitlist = async () => {
    if (!cls) return;
    setJoiningWl(true);
    try {
      const res = await joinWaitlist(cls.id);
      toast.success("Te has unido a la lista de espera", {
        description: `Posición ${res.pos}. Te avisaremos si se libera un sitio.`,
      });
    } catch (err) {
      toast.error("No se pudo unir a la lista de espera", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setJoiningWl(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="capitalize">{cls ? formatLongDate(cls.date) : ""}</SheetTitle>
          <SheetDescription>
            {cls ? formatTimeRange(cls.start_time, cls.end_time) : ""}
            {cls?.teacher ? ` · Profe ${cls.teacher}` : ""}
            {cls?.audience === "kids" ? " · Clase infantil" : ""}
          </SheetDescription>
        </SheetHeader>
        {cls ? (
          <div className="flex flex-col mt-6 gap-6 px-4">
            <div className="flex items-center gap-2">
              <span className={["h-2.5 w-2.5 rounded-full", capacityDotClass(level)].join(" ")} />
              <Badge variant="secondary">{capacityLabel(level)}</Badge>
              {waitlistCount > 0 ? (
                <Badge variant="outline">{waitlistCount} en lista de espera</Badge>
              ) : null}
            </div>
            <p className="text-sm text-muted-foreground">
              Esta clase está completa. Únete a la lista de espera y te avisaremos si se libera un
              sitio.
            </p>
            <Button
              className="w-full"
              size="lg"
              variant="secondary"
              onClick={() => void handleJoinWaitlist()}
              disabled={joiningWl || myWaitlistId !== null}
            >
              {myWaitlistId !== null
                ? "Ya estás en la lista de espera"
                : joiningWl
                  ? "Uniéndote…"
                  : "Unirme a la lista de espera"}
            </Button>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function DropInPaymentFlow({
  classes,
  guests,
  guestNames,
  onClose,
}: {
  classes: ClassWithCount[];
  guests: number;
  guestNames: string[];
  onClose: () => void;
}) {
  const [methodOpen, setMethodOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [bookingIds, setBookingIds] = useState<string[]>([]);
  const [reservedClasses, setReservedClasses] = useState<ClassWithCount[]>([]);
  const [reserving, setReserving] = useState(false);
  const [cashLoading, setCashLoading] = useState(false);
  const [cashDoneOpen, setCashDoneOpen] = useState(false);
  const [cashDoneTotal, setCashDoneTotal] = useState("");
  const [planLoading, setPlanLoading] = useState(false);
  const [makeupLoading, setMakeupLoading] = useState(false);
  // Classes already covered by a make-up (a class the student had paid and
  // cancelled in time) — they drop out of the amount left to pay.
  const [covered, setCovered] = useState<Set<string>>(new Set());

  const activeClasses = useMemo(
    () => classes.filter((c) => !covered.has(c.id)),
    [classes, covered],
  );
  const count = activeClasses.length;
  const paidClasses = reservedClasses.length > 0 ? reservedClasses : activeClasses;
  const priceRows = useSelectionQuoteBreakdown(paidClasses, guests);
  const totalLabel = formatEuros(priceRows.reduce((sum, row) => sum + row.cents, 0));

  const { count: makeupCount, refresh: refreshMakeups } = useMyMakeups();
  // A make-up or plan seat covers only the student herself; with companions
  // those options are hidden so the companions are never silently dropped.
  const usableMakeups = guests > 0 ? 0 : Math.min(makeupCount, count);

  // Plan credits only make sense when every selected class falls in the same
  // month (a plan is scoped to one month); mixed-month selections just fall
  // through to the regular cash/card flow below.
  const monthKeys = useMemo(
    () => new Set(activeClasses.map(billingMonthKey)),
    [activeClasses],
  );
  const singleMonth = monthKeys.size === 1 ? [...monthKeys][0] : null;
  const monthDate = useMemo(
    () => (singleMonth ? new Date(`${singleMonth}-01T00:00:00`) : undefined),
    [singleMonth],
  );
  const { hasPlan, remaining, planName } = useMyPlan(monthDate);
  const canUsePlan = Boolean(singleMonth) && hasPlan && guests === 0 && count > 0 && remaining >= count;

  useEffect(() => {
    if (count > 0) setMethodOpen(true);
  }, [count]);

  useEffect(() => {
    if (classes.length === 0) {
      setBookingIds([]);
      setReservedClasses([]);
      setReserving(false);
      setCashLoading(false);
      setCovered(new Set());
    }
  }, [classes.length]);

  const handleMakeupBooking = async () => {
    if (usableMakeups === 0) return;
    setMakeupLoading(true);
    const ordered = [...activeClasses].sort((a, b) =>
      `${a.date}${a.start_time}`.localeCompare(`${b.date}${b.start_time}`),
    );
    const target = ordered.slice(0, usableMakeups);
    const done: string[] = [];
    const failed: string[] = [];
    for (const c of target) {
      try {
        await bookMakeup(c.id);
        done.push(c.id);
      } catch (err) {
        failed.push(
          `${formatLongDate(c.date)} · ${formatTimeRange(c.start_time, c.end_time)}${
            err instanceof Error ? ` — ${err.message}` : ""
          }`,
        );
      }
    }
    setMakeupLoading(false);
    void refreshMakeups();
    if (failed.length > 0) {
      toast.error(
        done.length > 0 ? "Algunas clases no se pudieron recuperar" : "No se pudo recuperar",
        { description: failed.join(" | ") },
      );
    }
    if (done.length === 0) return;
    toast.success(
      done.length === 1
        ? "Clase recuperada · ya estaba pagada"
        : `${done.length} clases recuperadas · ya estaban pagadas`,
    );
    if (done.length === count) {
      setMethodOpen(false);
      onClose();
      return;
    }
    setCovered((prev) => new Set([...prev, ...done]));
    toast.info("Te quedan clases por pagar", {
      description: "Elige cómo quieres pagar las clases restantes.",
    });
  };

  const reserveBookings = useCallback(async () => {
    if (bookingIds.length > 0) return bookingIds;
    if (activeClasses.length === 0) throw new Error("No hay clases seleccionadas.");


    setReserving(true);
    const ordered = [...activeClasses].sort((a, b) =>
      `${a.date}${a.start_time}`.localeCompare(`${b.date}${b.start_time}`),
    );
    const createdIds: string[] = [];
    const createdClasses: ClassWithCount[] = [];
    const failed: string[] = [];

    for (const c of ordered) {
      try {
        const res = await bookClass(c.id, "drop_in", guests, guestNames);
        createdIds.push(res.booking_id);
        createdClasses.push(c);
      } catch (err) {
        failed.push(
          `${formatLongDate(c.date)} · ${formatTimeRange(c.start_time, c.end_time)}${
            err instanceof Error ? ` — ${err.message}` : ""
          }`,
        );
      }
    }

    setBookingIds(createdIds);
    setReservedClasses(createdClasses);
    setReserving(false);

    if (failed.length > 0) {
      toast.error(
        createdIds.length > 0 ? "Algunas clases no se pudieron preparar" : "No se pudo reservar",
        { description: failed.join(" | ") },
      );
    }
    if (createdIds.length === 0) throw new Error("No se pudo preparar ninguna reserva.");
    return createdIds;
  }, [bookingIds, activeClasses, guests, guestNames]);

  const handlePlanBooking = async () => {
    if (count === 0) return;
    setPlanLoading(true);
    const ordered = [...activeClasses].sort((a, b) =>
      `${a.date}${a.start_time}`.localeCompare(`${b.date}${b.start_time}`),
    );
    const createdIds: string[] = [];
    const failed: string[] = [];
    for (const c of ordered) {
      try {
        await bookClass(c.id, "plan");
        createdIds.push(c.id);
      } catch (err) {
        failed.push(
          `${formatLongDate(c.date)} · ${formatTimeRange(c.start_time, c.end_time)}${
            err instanceof Error ? ` — ${err.message}` : ""
          }`,
        );
      }
    }
    setPlanLoading(false);
    if (failed.length > 0) {
      toast.error(
        createdIds.length > 0 ? "Algunas clases no se pudieron reservar" : "No se pudo reservar",
        { description: failed.join(" | ") },
      );
    }
    if (createdIds.length === 0) return;
    setMethodOpen(false);
    toast.success(
      createdIds.length === 1 ? "Plaza reservada con tu plan" : "Plazas reservadas con tu plan",
    );
    onClose();
  };

  const handleDropInCash = async () => {
    if (count === 0) return;
    setCashLoading(true);
    let ids: string[];
    try {
      ids = await reserveBookings();
    } catch (err) {
      setCashLoading(false);
      toast.error("No se pudo reservar tu plaza", {
        description: err instanceof Error ? err.message : undefined,
      });
      return;
    }
    const { error } = await (
      supabase.rpc as unknown as (
        fn: string,
        args: Record<string, unknown>,
      ) => Promise<{ error: { message: string } | null }>
    )("pay_drop_in_cash_batch", {
      p_booking_ids: ids,
    });
    setCashLoading(false);
    if (error) {
      toast.error("No se pudo reservar tu plaza", { description: error.message });
      return;
    }
    setMethodOpen(false);
    setCashDoneTotal(totalLabel);
    setCashDoneOpen(true);
    toast.success(count === 1 ? "Plaza reservada" : "Plazas reservadas");
  };

  const fetchClientSecret = useCallback(async () => {
    const ids = await reserveBookings();
    const returnUrl = `${window.location.origin}/app/pago-exitoso?session_id={CHECKOUT_SESSION_ID}`;
    const { clientSecret } = await createDropInCheckout({
      bookingIds: ids,
      returnUrl,
      paymentMethod: "card",
    });
    return clientSecret;
  }, [reserveBookings]);

  const fetchHostedUrl = useCallback(async () => {
    const ids = await reserveBookings();
    const returnUrl = `${window.location.origin}/app/pago-exitoso?session_id={CHECKOUT_SESSION_ID}`;
    const { url } = await createDropInCheckout({
      bookingIds: ids,
      returnUrl,
      paymentMethod: "card",
      hosted: true,
    });
    return url;
  }, [reserveBookings]);

  return (
    <>
      <Dialog
        open={methodOpen}
        onOpenChange={(o) => {
          setMethodOpen(o);
          if (!o && !checkoutOpen) onClose();
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {usableMakeups >= count
                ? count === 1
                  ? "Esta clase ya está pagada"
                  : "Estas clases ya están pagadas"
                : `¿Cómo quieres pagar ${count === 1 ? "la clase" : `las ${count} clases`}?`}
            </DialogTitle>
            <DialogDescription>
              {usableMakeups >= count
                ? "Puedes recuperar la clase que cancelaste a tiempo sin pagar de nuevo."
                : `${totalLabel} · Guardamos tu plaza 30 minutos mientras completas el pago.`}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <MonthlyPriceBreakdown rows={priceRows} classes={paidClasses} />
            {guests > 0 && makeupCount > 0 ? (
              <p className="text-sm text-muted-foreground">
                Tienes {makeupCount} clase{makeupCount === 1 ? "" : "s"} por recuperar, pero la
                recuperación es solo para tu plaza. Para usarla, reserva sin acompañantes.
              </p>
            ) : null}
            {usableMakeups > 0 ? (
              <Button
                variant="outline"
                size="lg"
                className="h-auto items-start justify-start gap-3 whitespace-normal border-primary py-4 text-left"
                disabled={cashLoading || reserving || planLoading || makeupLoading}
                onClick={() => void handleMakeupBooking()}
              >
                <RotateCcw className="h-5 w-5 shrink-0 text-primary" />
                <span className="flex flex-col">
                  <span className="font-medium">
                    {makeupLoading
                      ? "Reservando…"
                      : usableMakeups === 1
                        ? "Recuperar clase ya pagada"
                        : `Recuperar ${usableMakeups} clases ya pagadas`}
                  </span>
                  <span className="text-sm text-muted-foreground">
                    Sin pagar de nuevo · tienes {makeupCount} clase{makeupCount === 1 ? "" : "s"} por
                    recuperar
                    {usableMakeups < count
                      ? ` · pagarás solo las ${count - usableMakeups} restantes`
                      : ""}
                  </span>
                </span>
              </Button>
            ) : null}
            {canUsePlan ? (
              <Button
                variant="outline"
                size="lg"
                className="h-auto items-start justify-start gap-3 whitespace-normal border-primary py-4 text-left"
                disabled={cashLoading || reserving || planLoading || makeupLoading}
                onClick={() => void handlePlanBooking()}
              >
                <BadgeCheck className="h-5 w-5 shrink-0 text-primary" />
                <span className="flex flex-col">
                  <span className="font-medium">
                    Usar mi plan{planName ? ` · ${planName}` : ""}
                  </span>
                  <span className="text-sm text-muted-foreground">
                    Incluida en tu plan · te queda{remaining === 1 ? "" : "n"} {remaining} clase
                    {remaining === 1 ? "" : "s"} este mes
                  </span>
                </span>
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="lg"
              className="h-auto items-start justify-start gap-3 whitespace-normal py-4 text-left"
              disabled={cashLoading || reserving || planLoading || makeupLoading}
              onClick={() => void handleDropInCash()}
            >
              <Banknote className="h-5 w-5 shrink-0" />
              <span className="flex flex-col">
                <span className="font-medium">Efectivo</span>
                <span className="text-sm text-muted-foreground">
                  Elige efectivo y la plaza queda reservada para pagar en el estudio
                </span>
              </span>
            </Button>
            <Button
              variant="outline"
              size="lg"
              className="h-auto items-start justify-start gap-3 whitespace-normal py-4 text-left"
              disabled={cashLoading || reserving || planLoading || makeupLoading}
              onClick={() => {
                setMethodOpen(false);
                setCheckoutOpen(true);
              }}
            >
              <CreditCard className="h-5 w-5 shrink-0" />
              <span className="flex flex-col">
                <span className="font-medium">Tarjeta</span>
                <span className="text-sm text-muted-foreground">Paga ahora con tarjeta</span>
              </span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog
        open={cashDoneOpen}
        onOpenChange={(o) => {
          setCashDoneOpen(o);
          if (!o) onClose();
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {count === 1 ? "Plaza reservada" : "Plazas reservadas"} · {cashDoneTotal}
            </DialogTitle>
            <DialogDescription>
              Si has elegido pagar tus clases en efectivo, puedes realizar el pago directamente en
              el taller el primer día de clase del mes al que corresponden tus clases.
            </DialogDescription>
          </DialogHeader>
          <MonthlyPriceBreakdown rows={priceRows} classes={paidClasses} />
          <p className="text-sm text-muted-foreground">
            No necesitas realizar ningún pago por adelantado para reservar tu plaza. Te hemos
            enviado un correo con la confirmación de tus clases.
          </p>
          <Button
            className="w-full"
            onClick={() => {
              setCashDoneOpen(false);
              onClose();
            }}
          >
            Entendido
          </Button>
        </DialogContent>
      </Dialog>

      <StripeCheckoutDialog
        open={checkoutOpen}
        onOpenChange={(o) => {
          setCheckoutOpen(o);
          if (!o) onClose();
        }}
        title={count === 1 ? "Pagar clase" : `Pagar ${count} clases`}
        fetchClientSecret={fetchClientSecret}
        fetchHostedUrl={fetchHostedUrl}
      />
    </>
  );
}
