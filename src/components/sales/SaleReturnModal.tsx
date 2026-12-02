"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Lock,
  RotateCcw,
  ShieldAlert,
  X,
  XCircle,
} from "lucide-react";
import {
  type ReturnItemCondition,
  type Sale,
  type SaleReturn,
  useStore,
} from "@/context/StoreContext";
import { useAuth } from "@/context/AuthContext";

interface SaleReturnModalProps {
  sale: Sale | null;
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: (ret: SaleReturn) => void;
}

interface ItemSelection {
  saleItemId: string;
  productId: string;
  productName: string;
  maxQty: number;
  selectedQty: number;
  unitPrice: number;
  unitName?: string;
  unitMultiplier?: number;
  condition: ReturnItemCondition;
  batchId?: string | null;
}

export default function SaleReturnModal({
  sale,
  isOpen,
  onClose,
  onSuccess,
}: SaleReturnModalProps) {
  const { state, formatPrice, processSaleReturn } = useStore();
  const { role } = useAuth();

  const [returnType, setReturnType] = useState<"full_cancel" | "partial_return">("partial_return");
  const [refundMode, setRefundMode] = useState<"immediate" | "deferred">("immediate");
  const [refundMethod, setRefundMethod] = useState<"cash" | "mobile_money" | "card">("cash");
  const [reason, setReason] = useState("");
  const [managerPin, setManagerPin] = useState("");
  const [itemsState, setItemsState] = useState<ItemSelection[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [completedReturn, setCompletedReturn] = useState<SaleReturn | null>(null);

  // Calcul des quantités déjà retournées pour cette vente
  const returnedQtyBySaleItem = useMemo(() => {
    const map = new Map<string, number>();
    if (!sale) return map;
    (state.saleReturns || [])
      .filter((r) => r.saleId === sale.id)
      .forEach((r) => {
        (r.items || []).forEach((it) => {
          map.set(it.saleItemId, (map.get(it.saleItemId) || 0) + Number(it.quantity || 0));
        });
      });
    return map;
  }, [sale, state.saleReturns]);

  useEffect(() => {
    if (!isOpen || !sale) return;
    setErrorMsg(null);
    setCompletedReturn(null);
    setReason("");
    setManagerPin("");
    setReturnType("partial_return");
    setRefundMode("immediate");
    setRefundMethod(sale.paymentMethod === "mobile_money" || sale.paymentMethod === "card" ? sale.paymentMethod : "cash");

    const mapped: ItemSelection[] = (sale.items || []).map((it, idx) => {
      const sid = it.id || `item-${idx}`;
      const alreadyRet = returnedQtyBySaleItem.get(sid) || 0;
      const remQty = Math.max(0, Number(it.quantity) - alreadyRet);
      return {
        saleItemId: sid,
        productId: it.productId,
        productName: it.productName,
        maxQty: remQty,
        selectedQty: 0,
        unitPrice: Number(it.unitPrice) || 0,
        unitName: it.unitName,
        unitMultiplier: it.unitMultiplier || 1,
        condition: "intact",
        batchId: it.batchId || null,
      };
    });
    setItemsState(mapped);
  }, [isOpen, sale, returnedQtyBySaleItem]);

  // En mode annulation totale, sélectionner automatiquement toutes les quantités restantes
  useEffect(() => {
    if (returnType === "full_cancel") {
      setItemsState((prev) =>
        prev.map((it) => ({ ...it, selectedQty: it.maxQty }))
      );
    }
  }, [returnType]);

  const totalReturnAmount = useMemo(() => {
    if (!sale) return 0;
    const raw = itemsState.reduce(
      (sum, it) => sum + (it.selectedQty || 0) * (it.unitPrice || 0),
      0
    );
    const maxReturnable = Math.max(0, sale.total - (sale.returnedAmount || 0));
    return Math.min(Math.round(raw * 100) / 100, maxReturnable);
  }, [itemsState, sale]);

  // Détection préventive si une validation Gérant (Code PIN) est nécessaire pour un caissier
  const requiresPinReasons = useMemo(() => {
    if (role === "admin" || !sale) return [];
    const reasons: string[] = [];
    const settings = state.settings;
    if (!settings.allowCashierReturns) {
      reasons.push("Retours caissier désactivés");
    }
    const activeSid = state.activeCashSession?.id;
    if (sale.sessionId && activeSid && sale.sessionId !== activeSid) {
      reasons.push("Vente d'une autre session / déjà clôturée");
    }
    if (itemsState.some((it) => it.selectedQty > 0 && it.condition !== "intact")) {
      reasons.push("Article déclaré endommagé ou non récupérable");
    }
    const opLimit = Number(settings.cashierRefundLimit) || 0;
    if (opLimit > 0 && totalReturnAmount > opLimit) {
      reasons.push(`Montant > plafond (${formatPrice(opLimit)})`);
    }
    if (activeSid) {
      const sessionReturns = (state.saleReturns || []).filter(
        (r) => r.sessionId === activeSid
      );
      const maxCount = Number(settings.cashierMaxReturnsPerSession) || 3;
      if (maxCount > 0 && sessionReturns.length >= maxCount) {
        reasons.push(`Max ${maxCount} retours/session atteint`);
      }
      const dailyLimit = Number(settings.cashierDailyRefundLimit) || 0;
      const sessionSum = sessionReturns.reduce((s, r) => s + r.totalReturnAmount, 0);
      if (dailyLimit > 0 && sessionSum + totalReturnAmount > dailyLimit) {
        reasons.push(`Plafond cumulé session dépassé (${formatPrice(dailyLimit)})`);
      }
    }
    return reasons;
  }, [role, sale, state.settings, state.activeCashSession, state.saleReturns, itemsState, totalReturnAmount, formatPrice]);

  if (!isOpen || !sale) return null;

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const chosen = itemsState.filter((it) => it.selectedQty > 0);
    if (chosen.length === 0) {
      setErrorMsg("Veuillez sélectionner au moins un article à retourner.");
      return;
    }
    if (reason.trim().length < 3) {
      setErrorMsg("Veuillez saisir une justification claire (minimum 3 caractères).");
      return;
    }
    if (requiresPinReasons.length > 0 && !managerPin.trim()) {
      setErrorMsg("Code PIN Gérant requis pour valider cette opération.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await processSaleReturn({
        saleId: sale.id,
        returnType,
        reason: reason.trim(),
        refundMode,
        refundMethod: refundMode === "immediate" ? refundMethod : undefined,
        items: chosen.map((it) => ({
          saleItemId: it.saleItemId,
          productId: it.productId,
          productName: it.productName,
          quantity: it.selectedQty,
          unitName: it.unitName,
          unitMultiplier: it.unitMultiplier,
          unitPrice: it.unitPrice,
          totalRefund: Math.round(it.selectedQty * it.unitPrice * 100) / 100,
          condition: it.condition,
          batchId: it.batchId,
        })),
        managerApproved: role === "admin" || requiresPinReasons.length > 0,
        managerPin: managerPin.trim() || undefined,
      });
      setCompletedReturn(res);
      if (onSuccess) onSuccess(res);
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : "Erreur lors de l'enregistrement du retour."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4 animate-fade-in">
      <div className="w-full sm:max-w-2xl max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-card border border-border shadow-2xl flex flex-col">
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between px-4 py-3.5 border-b border-border bg-card/95 backdrop-blur-xs">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-rose-500/15 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
              <RotateCcw className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-foreground truncate">
                Retour / Annulation de vente
              </h2>
              <p className="text-xs text-muted-foreground truncate">
                Ticket #{sale.id.slice(0, 8)} • Total initial : {formatPrice(sale.total)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
            aria-label="Fermer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {completedReturn ? (
          <div className="p-6 text-center space-y-4">
            <div className="mx-auto h-14 w-14 rounded-full bg-emerald-500/15 text-emerald-600 flex items-center justify-center">
              <CheckCircle2 className="h-8 w-8" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-foreground">
                {completedReturn.returnType === "full_cancel"
                  ? "Vente annulée avec succès"
                  : "Retour partiel enregistré"}
              </h3>
              <p className="text-sm text-muted-foreground mt-1">
                Montant :{" "}
                <span className="font-bold text-foreground">
                  {formatPrice(completedReturn.totalReturnAmount)}
                </span>{" "}
                •{" "}
                {completedReturn.refundMode === "deferred"
                  ? "Remboursement différé (en attente)"
                  : `Remboursé immédiatement (${completedReturn.refundMethod})`}
              </p>
            </div>
            <div className="rounded-xl bg-secondary/50 p-3 text-left text-xs space-y-1">
              <p>
                <span className="font-semibold">Référence :</span> {completedReturn.id.slice(0, 12)}
              </p>
              <p>
                <span className="font-semibold">Motif :</span> {completedReturn.reason}
              </p>
              <p>
                <span className="font-semibold">Articles :</span> {completedReturn.items.length} ligne(s) traitée(s)
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-full py-3 rounded-xl bg-primary text-primary-foreground font-semibold text-sm hover:opacity-90 transition-opacity"
            >
              Terminer
            </button>
          </div>
        ) : (
          <form onSubmit={handleConfirm} className="p-4 sm:p-5 space-y-4">
            {errorMsg && (
              <div className="flex items-start gap-2 rounded-xl bg-rose-500/10 border border-rose-500/30 p-3 text-xs text-rose-700 dark:text-rose-300">
                <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* Type d'opération */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setReturnType("partial_return")}
                className={`py-2.5 px-3 rounded-xl border text-xs font-bold transition-all min-h-[44px] ${
                  returnType === "partial_return"
                    ? "bg-primary text-primary-foreground border-primary shadow-xs"
                    : "bg-secondary/40 text-foreground border-border hover:bg-secondary"
                }`}
              >
                Retour partiel
              </button>
              <button
                type="button"
                onClick={() => setReturnType("full_cancel")}
                className={`py-2.5 px-3 rounded-xl border text-xs font-bold transition-all min-h-[44px] ${
                  returnType === "full_cancel"
                    ? "bg-rose-600 text-white border-rose-700 shadow-xs"
                    : "bg-secondary/40 text-foreground border-border hover:bg-secondary"
                }`}
              >
                Annulation totale
              </button>
            </div>

            {/* Articles & 3 états */}
            <div className="space-y-2">
              <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Articles & État physique
              </p>
              <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                {itemsState.map((it, idx) => (
                  <div
                    key={it.saleItemId}
                    className="rounded-xl border border-border bg-secondary/20 p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-foreground truncate">
                          {it.productName}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {formatPrice(it.unitPrice)} / {it.unitName || "Unité"} • Restant retournable :{" "}
                          <span className="font-bold">{it.maxQty}</span>
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <input
                          type="number"
                          min={0}
                          max={it.maxQty}
                          step="any"
                          disabled={returnType === "full_cancel" || it.maxQty <= 0}
                          value={it.selectedQty}
                          onChange={(e) => {
                            const val = Math.min(
                              it.maxQty,
                              Math.max(0, Number(e.target.value) || 0)
                            );
                            setItemsState((prev) =>
                              prev.map((row, rIdx) =>
                                rIdx === idx ? { ...row, selectedQty: val } : row
                              )
                            );
                          }}
                          className="w-16 rounded-lg border border-border bg-background px-2 py-1.5 text-center text-sm font-bold text-foreground"
                        />
                      </div>
                    </div>

                    {it.selectedQty > 0 && (
                      <div className="grid grid-cols-3 gap-1.5 pt-1">
                        {(
                          [
                            {
                              val: "intact",
                              label: "Intact (Stock)",
                              cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40",
                            },
                            {
                              val: "damaged",
                              label: "Endommagé",
                              cls: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40",
                            },
                            {
                              val: "unrecoverable",
                              label: "Irrécupérable",
                              cls: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/40",
                            },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.val}
                            type="button"
                            onClick={() =>
                              setItemsState((prev) =>
                                prev.map((row, rIdx) =>
                                  rIdx === idx ? { ...row, condition: opt.val } : row
                                )
                              )
                            }
                            className={`py-1.5 px-2 rounded-lg border text-[11px] font-semibold transition-all ${
                              it.condition === opt.val
                                ? opt.cls
                                : "bg-background border-border text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Mode de remboursement */}
            <div className="space-y-2">
              <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Mode de remboursement
              </p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setRefundMode("immediate")}
                  className={`py-2.5 px-3 rounded-xl border text-xs font-bold min-h-[44px] ${
                    refundMode === "immediate"
                      ? "bg-emerald-600 text-white border-emerald-700"
                      : "bg-secondary/40 text-foreground border-border"
                  }`}
                >
                  Remboursement immédiat
                </button>
                <button
                  type="button"
                  onClick={() => setRefundMode("deferred")}
                  className={`py-2.5 px-3 rounded-xl border text-xs font-bold min-h-[44px] ${
                    refundMode === "deferred"
                      ? "bg-amber-600 text-white border-amber-700"
                      : "bg-secondary/40 text-foreground border-border"
                  }`}
                >
                  Différé (Dû au client)
                </button>
              </div>

              {refundMode === "immediate" && (
                <div className="grid grid-cols-3 gap-2 pt-1">
                  {(
                    [
                      { val: "cash", label: "Espèces" },
                      { val: "mobile_money", label: "Mobile Money" },
                      { val: "card", label: "Carte" },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.val}
                      type="button"
                      onClick={() => setRefundMethod(m.val)}
                      className={`py-2 px-2 rounded-xl border text-xs font-semibold ${
                        refundMethod === m.val
                          ? "bg-primary/15 text-primary border-primary"
                          : "bg-background text-muted-foreground border-border"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Motif obligatoire */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Justification obligatoire *
              </label>
              <textarea
                required
                rows={2}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Ex : Erreur de saisie caissier, produit défectueux constaté par le client..."
                className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>

            {/* Garde-fou PIN Gérant si caissier hors périmètre */}
            {requiresPinReasons.length > 0 && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
                <div className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200">
                  <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
                  <div>
                    <p className="font-bold">Validation Gérant requise :</p>
                    <ul className="list-disc pl-4 mt-0.5 space-y-0.5">
                      {requiresPinReasons.map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Lock className="h-4 w-4 text-amber-600 shrink-0" />
                  <input
                    type="password"
                    inputMode="numeric"
                    value={managerPin}
                    onChange={(e) => setManagerPin(e.target.value)}
                    placeholder="Saisir le Code PIN Gérant"
                    className="flex-1 rounded-lg border border-amber-500/40 bg-background px-3 py-2 text-sm font-bold tracking-widest text-foreground"
                  />
                </div>
              </div>
            )}

            {/* Récapitulatif & Validation */}
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 border-t border-border">
              <div className="text-center sm:text-left">
                <p className="text-xs text-muted-foreground">Montant à rembourser</p>
                <p className="text-xl font-black text-rose-600 dark:text-rose-400">
                  {formatPrice(totalReturnAmount)}
                </p>
              </div>
              <div className="flex w-full sm:w-auto gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="flex-1 sm:flex-none px-4 py-3 rounded-xl border border-border text-sm font-semibold hover:bg-secondary"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={submitting || totalReturnAmount <= 0}
                  className="flex-1 sm:flex-none px-5 py-3 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-sm font-bold shadow-md transition-all min-h-[44px]"
                >
                  {submitting ? "Traitement..." : "Confirmer le retour"}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

