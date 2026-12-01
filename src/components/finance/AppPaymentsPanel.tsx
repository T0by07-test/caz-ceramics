import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, CreditCard, Wallet, RefreshCw, Undo2, Pencil } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { toast } from "sonner";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { supabase } from "@/integrations/supabase/client";
import { appPaymentGroupKey, visibleIncomePayments } from "@/lib/finance/payment-group";
import { matchesSearch } from "@/lib/finance/search";
import { billingMonthKey } from "@/lib/pricing";
import { currentPaymentAmounts } from "@/lib/current-payment-amounts";

/** Payments made through the app (card / Bizum / cash-at-studio), grouped per
 * checkout so each row reads like a ledger line: alumna, fecha, nº de clases,
 * importe, método and whether the money is already collected. */

type PaymentRow = {
  id: string;
  student_id: string;
  booking_id: string | null;
  subscription_id: string | null;
  amount_cents: number;
  status: string;
  method: string | null;
  created_at: string;
  stripe_session_id: string | null;
};

type Group = {
  key: string;
  paymentIds: string[];
  studentName: string;
  paidAt: string;
  classCount: number;
  classMonth: string; // YYYY-MM
  amountCents: number;
  method: string | null;
  collected: boolean;
  classDates: string[];
};

function formatEur(cents: number) {
  return new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(cents / 100);
}

function methodLabel(method: string | null) {
  if (method === "cash") return "Efectivo";
  if (method === "bizum") return "Bizum";
  if (method === "card") return "Tarjeta";
  if (method === "transfer") return "Transferencia";
  return "Sin método";
}

function monthLabel(month: string) {
  const [y, m] = month.split("-");
  const d = new Date(Number(y), Number(m) - 1, 1);
  return d.toLocaleDateString("es-ES", { month: "long", year: "numeric" });
}

function monthKey(date: string) {
  return date.slice(0, 7);
}

/** Solo los cobros en efectivo (marcados a mano) se pueden deshacer. */
function isCashGroup(g: Group) {
  return g.method === "cash" || g.key.startsWith("cash|");
}

/** Cuentas de prueba: no deben aparecer en el cuaderno de ingresos. */
const TEST_STUDENT_IDS = new Set([
  "be13cdc7-b2e0-4d4a-a547-7d7bce40bc82", // Cande Test fianl
  "f6697c19-790f-4edb-87c6-9245eace67cd", // Sofia Cordi
  "9a95373a-b8ee-44f6-8deb-d9ac705a11ba", // qwe werqw
]);

export function AppPaymentsPanel({
  monthOverride = null,
  studentQuery = "",
}: {
  /** Mes ISO (YYYY-MM) que obliga al panel a seguir el filtro de la página. */
  monthOverride?: string | null;
  /** Nombre a buscar: si trae algo, el panel busca en todos los meses. */
  studentQuery?: string;
} = {}) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirming, setConfirming] = useState<string | null>(null);
  const initialized = useRef(false);
  const [month, setMonth] = useState<string>(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  });

  const load = useCallback(async () => {
    setLoading(true);
    const { data: payments } = await supabase
      .from("payments")
      .select(
        "id, student_id, booking_id, subscription_id, amount_cents, status, method, created_at, stripe_session_id",
      )
      .gt("amount_cents", 0)
      .neq("status", "failed")
      .order("created_at", { ascending: false })
      .limit(1000);

    const allRows = ((payments ?? []) as PaymentRow[]).filter(
      (r) => !TEST_STUDENT_IDS.has(r.student_id),
    );
    let rows: PaymentRow[];
    try {
      rows = visibleIncomePayments(await currentPaymentAmounts(allRows));
    } catch (error) {
      setGroups([]);
      setLoading(false);
      toast.error(error instanceof Error ? error.message : "No se pudo actualizar el importe pendiente.");
      return;
    }

    const studentIds = Array.from(new Set(rows.map((r) => r.student_id)));

    // `.in()` with hundreds of ids blows past the request URL limit, so page it.
    const fetchIn = async <T,>(
      table: string,
      cols: string,
      ids: string[],
      col = "id",
    ): Promise<T[]> => {
      const out: T[] = [];
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100);
        const { data } = await (
          supabase.from as unknown as (t: string) => {
            select: (c: string) => { in: (col: string, v: string[]) => Promise<{ data: T[] | null }> };
          }
        )(table)
          .select(cols)
          .in(col, chunk);
        if (data) out.push(...data);
      }
      return out;
    };

    const [profiles, bookings, subscriptions] = await Promise.all([
      fetchIn<{ id: string; name: string | null; surname: string | null; email: string | null }>(
        "profiles",
        "id, name, surname, email",
        studentIds,
      ),
      // Fetch every booking of these alumnas (not only the ones directly linked to
      // a payment) so plan-style payments can still be filed under the month their
      // classes actually take place in.
      fetchIn<{ id: string; class_id: string; student_id: string; status: string }>(
        "bookings",
        "id, class_id, student_id, status",
        studentIds,
        "student_id",
      ),
      // Plan payments carry no booking: the subscription's month is the month the
      // studio actually bills for (a plan bought in August can be for September).
      fetchIn<{ id: string; month: string }>(
        "subscriptions",
        "id, month",
        Array.from(new Set(rows.map((r) => r.subscription_id).filter((v): v is string => !!v))),
      ),
    ]);

    const subscriptionMonth = new Map(subscriptions.map((s) => [s.id, monthKey(s.month)]));
    const classIds = Array.from(new Set(bookings.map((b) => b.class_id)));
    const classes = await fetchIn<{ id: string; date: string; billing_month: string | null }>("classes", "id, date, billing_month", classIds);


    const nameById = new Map(
      ((profiles ?? []) as { id: string; name: string | null; surname: string | null; email: string | null }[]).map(
        (p) => [p.id, [p.name, p.surname].filter(Boolean).join(" ").trim() || p.email || "—"],
      ),
    );
    const classDateById = new Map(classes.map((c) => [c.id, c.date]));
    const classMonthById = new Map(classes.map((c) => [c.id, billingMonthKey(c)]));
    const bookingClassDate = new Map(
      bookings.map((b) => [b.id, classDateById.get(b.class_id) ?? null]),
    );
    const bookingClassMonth = new Map(bookings.map((b) => [b.id, classMonthById.get(b.class_id) ?? null]));
    // The month a student's classes belong to: what the studio actually bills for.
    const studentClassMonth = new Map<string, string>();
    for (const b of bookings) {
      if (!["reserved", "confirmed", "attended"].includes(b.status)) continue;
      const m = classMonthById.get(b.class_id);
      if (!m) continue;
      const current = studentClassMonth.get(b.student_id);
      if (!current || m < current) studentClassMonth.set(b.student_id, m);
    }

    const byKey = new Map<string, Group>();
    for (const p of rows) {
      const classDate = p.booking_id ? bookingClassDate.get(p.booking_id) ?? null : null;
      const fallbackMonth =
        (p.subscription_id ? subscriptionMonth.get(p.subscription_id) : null) ??
        studentClassMonth.get(p.student_id) ??
        monthKey(p.created_at);
      const classMonth = (p.booking_id ? bookingClassMonth.get(p.booking_id) : null) ?? fallbackMonth;
      // Cash payments are booked one class at a time (each with its own
      // "cash:…" session id), so they'd otherwise appear as one 30 € line per
      // class. Group them per alumna and class month with the total instead;
      // card/Bizum keep their real Stripe session as the key.
      const isCash = p.method === "cash" || (p.stripe_session_id?.startsWith("cash:") ?? false);
      const key = appPaymentGroupKey(p, classMonth);
      const existing = byKey.get(key);
      if (existing) {
        existing.amountCents += p.amount_cents;
        existing.classCount += p.booking_id ? 1 : 0;
        existing.paymentIds.push(p.id);
        if (classDate) existing.classDates.push(classDate);
        existing.collected = existing.collected && p.status === "confirmed";
        if (classMonth < existing.classMonth) {
          existing.classMonth = classMonth;
        }
      } else {
        byKey.set(key, {
          key,
          paymentIds: [p.id],
          studentName: nameById.get(p.student_id) ?? "—",
          paidAt: p.created_at,
          classCount: p.booking_id ? 1 : 0,
          classMonth,
          amountCents: p.amount_cents,
          method: isCash ? "cash" : p.method,
          collected: p.status === "confirmed",
          classDates: classDate ? [classDate] : [],
        });
      }
    }


    const list = Array.from(byKey.values()).sort((a, b) => (a.paidAt < b.paidAt ? 1 : -1));
    setGroups(list);
    // Default to the month that actually has app bookings (the studio bills the
    // month the classes happen in, which is usually ahead of "today").
    if (!initialized.current) {
      initialized.current = true;
      // Land on the month with most bookings (the studio bills the month the
      // classes happen in, usually ahead of "today").
      const counts = new Map<string, number>();
      for (const g of list) counts.set(g.classMonth, (counts.get(g.classMonth) ?? 0) + 1);
      const best = Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : -1))[0];
      if (best) setMonth(best[0]);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
    const channel = supabase.channel("income-current-payments")
      .on("postgres_changes", { event: "*", schema: "public", table: "payments" }, () => void load())
      .on("postgres_changes", { event: "*", schema: "public", table: "bookings" }, () => void load())
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [load]);

  // Cuando la página tiene un mes elegido, ese mes manda aquí también: así
  // filtrar por "OCTUBRE" no deja abajo los pagos de la app de otro mes.
  const override = monthOverride && /^\d{4}-\d{2}$/.test(monthOverride) ? monthOverride : null;
  const effectiveMonth = override ?? month;

  const months = useMemo(() => {
    const set = new Set(groups.map((g) => g.classMonth));
    set.add(effectiveMonth);
    return Array.from(set).sort().reverse();
  }, [groups, effectiveMonth]);

  // Con una búsqueda de alumna activa el mes deja de filtrar: escribir un nombre
  // debe encontrarla aunque su cobro sea de otro mes.
  const searching = studentQuery.trim() !== "";
  const visible = useMemo(() => {
    if (!searching) return groups.filter((g) => g.classMonth === effectiveMonth);
    return groups.filter((g) => matchesSearch(g.studentName, studentQuery));
  }, [groups, effectiveMonth, searching, studentQuery]);

  const totals = useMemo(() => {
    let collected = 0;
    let pending = 0;
    for (const g of visible) {
      if (g.collected) collected += g.amountCents;
      else pending += g.amountCents;
    }
    return { collected, pending };
  }, [visible]);

  const undoCollected = async (g: Group) => {
    setConfirming(g.key);
    for (const id of g.paymentIds) {
      const { error } = await supabase.rpc("admin_unconfirm_payment", { p_payment_id: id });
      if (error) {
        setConfirming(null);
        toast.error("No se pudo deshacer el cobro", { description: error.message });
        return;
      }
    }
    setConfirming(null);
    toast.success("Cobro deshecho", {
      description: `${g.studentName} · vuelve a pendiente`,
    });
    await load();
  };

  const [editing, setEditing] = useState<Group | null>(null);
  const [editValue, setEditValue] = useState("");
  const [saving, setSaving] = useState(false);
  const openEdit = (g: Group) => {
    setEditing(g);
    setEditValue((g.amountCents / 100).toString().replace(".", ","));
  };
  const saveAmount = async () => {
    if (!editing) return;
    let v = editValue.replace(/[€\s]/g, "");
    if (v.includes(",")) v = v.replace(/\./g, "").replace(",", ".");
    const n = Number(v);
    if (v === "" || Number.isNaN(n) || n < 0) {
      toast.error("El importe no es válido");
      return;
    }
    setSaving(true);
    const { error } = await supabase.rpc("admin_set_payments_amount", {
      p_payment_ids: editing.paymentIds,
      p_amount_cents: Math.round(n * 100),
    });
    setSaving(false);
    if (error) {
      toast.error("No se pudo cambiar el importe", { description: error.message });
      return;
    }
    toast.success("Importe actualizado", { description: `${editing.studentName} · ${formatEur(Math.round(n * 100))}` });
    setEditing(null);
    await load();
  };

  const markCollected = async (g: Group) => {
    setConfirming(g.key);
    for (const id of g.paymentIds) {
      const { error } = await supabase.rpc("admin_confirm_payment", { p_payment_id: id });
      if (error) {
        setConfirming(null);
        toast.error("No se pudo marcar como cobrado", { description: error.message });
        return;
      }
    }
    setConfirming(null);
    toast.success("Pago cobrado", { description: `${g.studentName} · ${formatEur(g.amountCents)}` });
    await load();
  };

  return (
    <Card>
      <CardContent className="flex flex-col gap-4 p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <p className="text-label text-muted-foreground">Pagos de la app</p>
            <p className="text-body mt-1 text-muted-foreground">
              Cobros y pagos pendientes de las clases del mes
            </p>
          </div>
          <div className="flex items-end gap-2">
            {override ? (
              <div className="flex shrink-0 flex-col gap-1 pb-1.5">
                <span className="text-label whitespace-nowrap text-muted-foreground">
                  Mes de las clases
                </span>
                <span className="text-sm font-medium whitespace-nowrap capitalize">
                  {monthLabel(override)}
                </span>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <Label htmlFor="app-payments-month">Mes de las clases</Label>
                <Select value={month} onValueChange={setMonth}>
                  <SelectTrigger id="app-payments-month" className="w-[180px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {months.map((m) => (
                      <SelectItem key={m} value={m}>
                        {monthLabel(m)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <Button variant="outline" size="icon" aria-label="Actualizar" onClick={() => void load()}>
              <RefreshCw className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {searching && (
          <p className="text-xs text-muted-foreground">
            Buscando «{studentQuery.trim()}» en todos los meses · {visible.length}{" "}
            {visible.length === 1 ? "pago" : "pagos"}
          </p>
        )}

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-md border border-border p-3">
            <p className="text-label text-muted-foreground">Cobrado</p>
            <p className="mt-1 text-xl font-normal text-success">{formatEur(totals.collected)}</p>
          </div>
          <div className="rounded-md border border-border p-3">
            <p className="text-label text-muted-foreground">Pendiente de cobro</p>
            <p className="mt-1 text-xl font-normal text-warning">{formatEur(totals.pending)}</p>
          </div>
          <div className="rounded-md border border-border p-3">
            <p className="text-label text-muted-foreground">Pagos</p>
            <p className="mt-1 text-xl font-normal">{visible.length}</p>
          </div>
        </div>

        {loading ? (
          <div className="flex flex-col gap-2">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        ) : visible.length === 0 ? (
          <EmptyState
            title={
              searching
                ? `Sin pagos de «${studentQuery.trim()}»`
                : "Sin pagos de la app en este mes"
            }
            description={
              searching
                ? "Comprueba el nombre o quita la búsqueda para ver el mes completo."
                : "Cuando una alumna reserve desde la web aparecerá aquí."
            }
          />
        ) : (
          <>
            <ul className="divide-y divide-border md:hidden">
              {visible.map((g) => (
                <li key={g.key} className="flex flex-col gap-1.5 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{g.studentName}</p>
                      <p className="text-xs text-muted-foreground">
                        {searching && (
                          <span className="capitalize">{monthLabel(g.classMonth)} · </span>
                        )}
                        {new Date(g.paidAt).toLocaleDateString("es-ES")} ·{" "}
                        {g.classCount > 0
                          ? `${g.classCount} ${g.classCount === 1 ? "clase" : "clases"}`
                          : "Plan"}{" "}
                        · {methodLabel(g.method)}
                      </p>
                      <ClassDates dates={g.classDates} />
                    </div>
                    <span className="shrink-0 font-normal tabular-nums">
                      {formatEur(g.amountCents)}
                      {isCashGroup(g) && (
                        <Button size="icon" variant="ghost" className="ml-1 h-7 w-7" aria-label="Editar importe" onClick={() => openEdit(g)}>
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <StatusBadge collected={g.collected} method={g.method} />
                    {!g.collected && isCashGroup(g) ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={confirming === g.key}
                        onClick={() => void markCollected(g)}
                      >
                        <Check className="mr-1 h-3.5 w-3.5" /> Marcar cobrado
                      </Button>
                    ) : isCashGroup(g) ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={confirming === g.key}
                        onClick={() => void undoCollected(g)}
                      >
                        <Undo2 className="mr-1 h-3.5 w-3.5" /> Deshacer cobro
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>

            <div className="hidden overflow-x-auto md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Fecha</TableHead>
                    {searching && <TableHead>Mes de las clases</TableHead>}
                    <TableHead>Alumna</TableHead>
                    <TableHead>Clases</TableHead>
                    <TableHead>Método</TableHead>
                    <TableHead>Estado</TableHead>
                    <TableHead className="text-right">Importe</TableHead>
                    <TableHead className="text-right">Acción</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visible.map((g) => (
                    <TableRow key={g.key}>
                      <TableCell className="whitespace-nowrap text-muted-foreground">
                        {new Date(g.paidAt).toLocaleDateString("es-ES")}
                      </TableCell>
                      {searching && (
                        <TableCell className="whitespace-nowrap capitalize text-muted-foreground">
                          {monthLabel(g.classMonth)}
                        </TableCell>
                      )}
                      <TableCell className="font-medium">{g.studentName}</TableCell>
                      <TableCell>{g.classCount > 0 ? g.classCount : "Plan"}<ClassDates dates={g.classDates} /></TableCell>
                      <TableCell className="text-muted-foreground">
                        <span className="inline-flex items-center gap-1.5">
                          {g.method === "cash" ? (
                            <Wallet className="h-3.5 w-3.5" />
                          ) : (
                            <CreditCard className="h-3.5 w-3.5" />
                          )}
                          {methodLabel(g.method)}
                        </span>
                      </TableCell>
                      <TableCell>
                        <StatusBadge collected={g.collected} method={g.method} />
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatEur(g.amountCents)}
                        {isCashGroup(g) && (
                        <Button size="icon" variant="ghost" className="ml-1 h-7 w-7" aria-label="Editar importe" onClick={() => openEdit(g)}>
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      </TableCell>
                      <TableCell className="text-right">
                        {g.collected ? (
                          isCashGroup(g) ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={confirming === g.key}
                              onClick={() => void undoCollected(g)}
                            >
                              <Undo2 className="mr-1 h-3.5 w-3.5" /> Deshacer cobro
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )
                        ) : isCashGroup(g) ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={confirming === g.key}
                            onClick={() => void markCollected(g)}
                          >
                            <Check className="mr-1 h-3.5 w-3.5" /> Marcar cobrado
                          </Button>
                        ) : <span className="text-xs text-muted-foreground">Sin completar</span>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </CardContent>
      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Editar importe</DialogTitle>
            <DialogDescription>
              {editing ? `${editing.studentName} · ${editing.classCount > 0 ? `${editing.classCount} clases` : "Plan"}` : ""}. Es lo que la alumna verá como importe a pagar.
            </DialogDescription>
          </DialogHeader>
          <Label htmlFor="edit-amount">Importe (€)</Label>
          <Input id="edit-amount" inputMode="decimal" value={editValue} onChange={(e) => setEditValue(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void saveAmount()} />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditing(null)}>Cancelar</Button>
            <Button disabled={saving} onClick={() => void saveAmount()}>Guardar</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function StatusBadge({ collected, method }: { collected: boolean; method: string | null }) {
  if (collected) return <Badge className="bg-success text-success-foreground">Cobrado</Badge>;
  return (
    <Badge className="bg-warning text-warning-foreground">
      {method === "cash" ? "Pendiente · efectivo" : method === "card" ? "Pendiente · tarjeta" : "Pendiente · sin pagar"}
    </Badge>
  );
}

function ClassDates({ dates }: { dates: string[] }) {
  if (dates.length === 0) return null;
  return <p className="mt-1 text-xs text-muted-foreground">{[...new Set(dates)].sort().map((date) => new Date(`${date}T12:00:00`).toLocaleDateString("es-ES", { day: "numeric", month: "short" })).join(" · ")}</p>;
}
