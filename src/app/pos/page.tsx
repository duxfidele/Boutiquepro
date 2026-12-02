"use client";

import React, { useState, useMemo, useRef } from "react";
import { useStore, Sale, CashSession, getSalesForSession, getSessionStats, SessionStats, DebtPayment, Quote, QuoteItem } from "@/context/StoreContext";
import { ProductAvatar } from "@/components/ui/ProductAvatar";
import { formatDecomposedStock } from "@/lib/stockDisplay";
import {
  ShoppingCart,
  Search,
  Plus,
  Minus,
  Trash2,
  CreditCard,
  Smartphone,
  Banknote,
  Receipt,
  BookOpen,
  Phone,
  Printer,
  X,
  Check,
  Percent,
  User,
  ChevronDown,
  FileText,
  Download,
  Loader2,
  Lock,
  Unlock,
  History,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ShieldCheck,
  Wifi,
  WifiOff,
  RefreshCw,
  CloudOff,
  Zap,
  MessageCircle,
  RotateCcw,
} from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import SubscriptionModal from "@/components/subscription/SubscriptionModal";
import SaleReturnModal from "@/components/sales/SaleReturnModal";
import { exportElementToPdf } from "@/lib/pdf";
import { supabase } from "@/lib/supabase";
import { WhatsAppModal } from "@/components/ui/WhatsAppModal";
import { buildWhatsAppReceiptText, buildWhatsAppDebtReminderText, getWhatsAppUrl, formatWhatsAppNumber } from "@/lib/whatsapp";
import SyncCenterModal, { NetworkStatusPill } from "@/components/offline/SyncCenterModal";
import { generateClientUUID } from "@/lib/offlineQueue";

const paymentMethods = [
  { id: "cash" as const, label: "Espèces", icon: Banknote, color: "bg-green-500/10 text-green-600 border-green-500/30" },
  { id: "mobile_money" as const, label: "Mobile Money", icon: Smartphone, color: "bg-orange-500/10 text-orange-600 border-orange-500/30" },
  { id: "card" as const, label: "Carte", icon: CreditCard, color: "bg-blue-500/10 text-blue-600 border-blue-500/30" },
  { id: "credit" as const, label: "Dette / Crédit", icon: BookOpen, color: "bg-purple-500/10 text-purple-600 border-purple-500/30" },
];

export default function POSPage() {
  const {
    state,
    dispatch,
    formatPrice,
    activeCashSession,
    cashSessions,
    openCashSession,
    closeCashSession,
  } = useStore();
  const { user, role, subscription, canOfferCredit, canPrintReceipts, signOut, isModuleActive, getModuleStatus, activeStore } = useAuth();
  const isMultiUnits = isModuleActive('multi_units');
  const [subModalOpen, setSubModalOpen] = useState(false);
  const [showSyncCenter, setShowSyncCenter] = useState(false);
  const [posNotice, setPosNotice] = useState<{ type: "error" | "success" | "info"; text: string } | null>(null);
  const notifyPos = (type: "error" | "success" | "info", text: string) => {
    setPosNotice({ type, text });
    window.setTimeout(() => {
      setPosNotice((prev) => (prev?.text === text ? null : prev));
    }, 5500);
  };
  // Profil du caissier chargé depuis la base de données
  const [cashierProfile, setCashierProfile] = useState<{ full_name?: string; phone?: string } | null>(null);

  React.useEffect(() => {
    if (user?.id) {
      supabase
        .from("profiles")
        .select("full_name")
        .eq("id", user.id)
        .maybeSingle()
        .then(({ data }) => {
          if (data && data.full_name) {
            setCashierProfile(prev => ({ ...prev, full_name: data.full_name }));
          }
        });
    }
  }, [user?.id]);

  // Résolution propre de l'identité et du numéro du caissier/gérant
  const getCashierInfo = () => {
    // 1. Nom réel du caissier
    let name = "";
    if (activeCashSession?.cashierName && activeCashSession.cashierName !== "Caissier" && !activeCashSession.cashierName.includes("@")) {
      name = activeCashSession.cashierName;
    } else if (cashierProfile?.full_name && cashierProfile.full_name !== "Caissier") {
      name = cashierProfile.full_name;
    } else if (user?.user_metadata?.full_name && user.user_metadata.full_name !== "Caissier") {
      name = user.user_metadata.full_name;
    } else if (user?.user_metadata?.name && user.user_metadata.name !== "Caissier") {
      name = user.user_metadata.name;
    } else if (typeof window !== "undefined" && localStorage.getItem("cashier_name")) {
      name = localStorage.getItem("cashier_name") || "";
    } else if (user?.email) {
      const clean = user.email.split("@")[0];
      name = clean.charAt(0).toUpperCase() + clean.slice(1);
    } else if (role === "admin") {
      name = state.settings?.managerName || "Gérant";
    }

    // 2. Numéro du caissier enregistré dans son compte ou en session
    let phone = user?.user_metadata?.phone || user?.phone || cashierProfile?.phone || "";
    if (!phone && typeof window !== "undefined") {
      phone = localStorage.getItem("cashier_phone") || "";
    }

    return { 
      name: name.trim() || (role === "admin" ? "Gérant" : "Caissier"), 
      phone: phone.trim() 
    };
  };

  const getCashierDisplayName = (rawName?: string) => {
    if (rawName && !rawName.includes("@") && rawName !== user?.email?.split("@")[0] && rawName !== user?.email && rawName !== "Caissier") {
      return rawName;
    }
    return getCashierInfo().name;
  };


  // Cash Session States
  const [showOpenModal, setShowOpenModal] = useState(false);

  // Auto-invitation ouverture de caisse pour le caissier
  React.useEffect(() => {
    if (role === "cashier" && !activeCashSession) {
      const prompted = typeof window !== "undefined" && sessionStorage.getItem("prompted_open_cash_session");
      if (!prompted) {
        sessionStorage.setItem("prompted_open_cash_session", "true");
        setShowOpenModal(true);
      }
    }
  }, [role, activeCashSession]);
  const [showCloseModal, setShowCloseModal] = useState(false);
  const [showRapportXModal, setShowRapportXModal] = useState(false);
  const [showReturnsDrawerModal, setShowReturnsDrawerModal] = useState(false);
  const [selectedSaleForReturn, setSelectedSaleForReturn] = useState<Sale | null>(null);
  const [showRapportZModal, setShowRapportZModal] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [showDueDebtsModal, setShowDueDebtsModal] = useState(false);
  const [selectedZSession, setSelectedZSession] = useState<CashSession | null>(null);
  
  const [openingAmountInput, setOpeningAmountInput] = useState<number | "">(0);
  const [closingAmountInput, setClosingAmountInput] = useState<number | "">("");
  const [closingNotesInput, setClosingNotesInput] = useState("");
  const [isClosingSubmitting, setIsClosingSubmitting] = useState(false);
  const rapportZRef = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("Tous");
  const [discountType, setDiscountType] = useState<"percent" | "fixed">("percent");
  const [discountValue, setDiscountValue] = useState<number | "">("");
  const [amountGiven, setAmountGiven] = useState<number | "">("");
  const [payMethod, setPayMethod] = useState<"cash" | "mobile_money" | "card" | "credit">("cash");
  const [customerPhone, setCustomerPhone] = useState("");
  const [downPayment, setDownPayment] = useState<number | "">("");
  const [dueDate, setDueDate] = useState<string>("");
  const [customerName, setCustomerName] = useState("");
  const [showReceipt, setShowReceipt] = useState(false);
  const [showInvoice, setShowInvoice] = useState(false);
  const [lastSale, setLastSale] = useState<Sale | null>(null);
  const [showSuccess, setShowSuccess] = useState(false);
  const receiptRef = useRef<HTMLDivElement>(null);
  const invoiceRef = useRef<HTMLDivElement>(null);
  const [isDownloadingReceipt, setIsDownloadingReceipt] = useState(false);
  const [isDownloadingInvoice, setIsDownloadingInvoice] = useState(false);
  const [isDownloadingRapportZ, setIsDownloadingRapportZ] = useState(false);

  const [whatsappModalData, setWhatsappModalData] = useState<{
    isOpen: boolean;
    phone: string;
    customerName: string;
    messageText: string;
    saleId?: string;
  }>({
    isOpen: false,
    phone: "",
    customerName: "",
    messageText: "",
  });

  const handleOpenWhatsAppForSale = (sale: Sale) => {
    const cashier = getCashierInfo();
    const text = buildWhatsAppReceiptText(sale, state.settings, {
      cashierName: cashier.name,
      cashierPhone: cashier.phone,
    });
    const cleanPhone = formatWhatsAppNumber(sale.customerPhone);
    
    if (cleanPhone) {
      const url = getWhatsAppUrl(cleanPhone, text);
      window.open(url, "_blank", "noopener,noreferrer");
    } else {
      setWhatsappModalData({
        isOpen: true,
        phone: sale.customerPhone || "",
        customerName: sale.customerName || "",
        messageText: text,
        saleId: sale.id,
      });
    }
  };

  const handleWhatsAppPhoneUpdated = (newPhone: string) => {
    if (whatsappModalData.saleId) {
      if (lastSale && lastSale.id === whatsappModalData.saleId) {
        setLastSale({ ...lastSale, customerPhone: newPhone });
      }
    }
  };

  const handleOpenWhatsAppReminder = (debt: Sale) => {
    const cashier = getCashierInfo();
    const remaining = debt.remainingAmount ?? (debt.total - (debt.amountPaid || 0));
    const text = buildWhatsAppDebtReminderText(debt, state.settings, remaining, {
      cashierName: cashier.name,
      cashierPhone: cashier.phone,
    });
    const cleanPhone = formatWhatsAppNumber(debt.customerPhone);
    if (cleanPhone) {
      const url = getWhatsAppUrl(cleanPhone, text);
      window.open(url, "_blank", "noopener,noreferrer");
    } else {
      setWhatsappModalData({
        isOpen: true,
        phone: debt.customerPhone || "",
        customerName: debt.customerName || "",
        messageText: text,
        saleId: debt.id,
      });
    }
  };

  const allCategories = ["Tous", ...state.categories.map(c => c.name)];

  const filteredProducts = useMemo(() => {
    const sLower = search.toLowerCase();
    const allowNegative = Boolean(state.settings?.allowNegativeStock);
    return state.products.filter((p) => {
      const matchSearch =
        p.name.toLowerCase().includes(sLower) ||
        p.sku.toLowerCase().includes(sLower) ||
        (isMultiUnits && (p.units || []).some((u) =>
          u.name.toLowerCase().includes(sLower) ||
          (u.barcode && u.barcode.toLowerCase() === sLower)
        ));
      const matchCategory = categoryFilter === "Tous" || p.category === categoryFilter;
      return matchSearch && matchCategory && (allowNegative ? true : p.stock > 0);
    });
  }, [state.products, search, categoryFilter, state.settings?.allowNegativeStock, isMultiUnits]);

  const cart = (state.cart || []).filter((c) => c && c.product);
  const subtotal = cart.reduce((sum, c) => {
    const itemPrice = c.unitPrice ?? (c.selectedUnit ? (c.selectedUnit.price ?? (c.product.price * c.selectedUnit.multiplier)) : (c.product?.price || 0));
    const lineTotal = c.customTotal !== undefined ? c.customTotal : Math.round(itemPrice * (c.quantity || 1));
    return sum + lineTotal;
  }, 0);
  const taxAmount = 0; // TVA Supprimée
  
  // Calcul dynamique de la remise (priorité au pourcentage déduit du coût total)
  const discountAmount = useMemo(() => {
    if (!discountValue || Number(discountValue) <= 0) return 0;
    const val = Number(discountValue);
    if (discountType === "percent") {
      return Math.round((subtotal * Math.min(100, Math.max(0, val))) / 100);
    }
    return Math.min(subtotal, Math.max(0, val));
  }, [discountValue, discountType, subtotal]);

  const total = Math.max(0, subtotal - discountAmount);

  const handleCompleteSale = () => {
    if (cart.length === 0) return;

    const allowNegativeStock = Boolean(state.settings?.allowNegativeStock);
    if (!allowNegativeStock) {
      for (const item of cart) {
        const mult = item.selectedUnit?.multiplier ?? 1;
        const refNeeded = (item.quantity || 1) * mult;
        if (refNeeded > item.product.stock) {
          notifyPos(
            "error",
            `Encaissement bloqué (Mode Strict) : "${item.product.name}" n'a que ${item.product.stock} en stock (${refNeeded} demandé).`
          );
          return;
        }
      }
    }

    if (!activeCashSession) {
      notifyPos(
        "error",
        "La caisse est fermée. Veuillez ouvrir la caisse avec votre fond initial avant d'encaisser."
      );
      setOpeningAmountInput("");
      setShowOpenModal(true);
      return;
    }

    if (payMethod === "credit" && !canOfferCredit) {
      setSubModalOpen(true);
      return;
    }
    if (payMethod === "credit" && !customerName.trim()) {
      notifyPos(
        "error",
        "Le nom du client est obligatoire pour enregistrer une vente à crédit."
      );
      return;
    }

    const finalAmountGiven = payMethod === "cash" && amountGiven ? Number(amountGiven) : undefined;
    const change = finalAmountGiven ? Math.max(0, finalAmountGiven - total) : undefined;

    const isCredit = payMethod === "credit";
    const deposit = isCredit ? (downPayment !== "" ? Number(downPayment) : 0) : total;
    const remaining = isCredit ? Math.max(0, total - deposit) : 0;
    const status = isCredit ? (remaining === 0 ? "paid" : (deposit > 0 ? "partial" : "unpaid")) : "paid";
    const now = new Date().toISOString();
    const saleId = generateClientUUID();

    const initialPayments: DebtPayment[] = (isCredit && deposit > 0) ? [{
      id: generateClientUUID(),
      saleId,
      amount: deposit,
      paymentMethod: "cash",
      paidAt: now,
      note: "Acompte initial à la caisse",
      cashierName: getCashierDisplayName(activeCashSession?.cashierName),
    }] : [];

    const sale: Sale = {
      id: saleId,
      items: cart.map((c) => {
        const mult = c.selectedUnit?.multiplier ?? 1;
        const uPrice = c.unitPrice ?? (c.selectedUnit ? (c.selectedUnit.price ?? (c.product.price * mult)) : c.product.price);
        const uName = (c.selectedUnit && c.selectedUnit.multiplier !== 1) ? c.selectedUnit.name : 'Unité';
        const qtyRef = Math.round((c.quantity * mult) * 1000) / 1000;
        const lineTotal = c.customTotal !== undefined ? c.customTotal : Math.round(uPrice * c.quantity);
        const prodBatches = (state.batches || [])
          .filter((b) => b.productId === c.product.id && b.currentQuantity > 0)
          .sort((a, b) => new Date(a.expiryDate).getTime() - new Date(b.expiryDate).getTime());
        const primaryBatch = prodBatches[0];

        return {
          productId: c.product.id,
          productName: c.product.name,
          quantity: c.quantity,
          unitPrice: uPrice,
          total: lineTotal,
          unitName: uName,
          unitMultiplier: mult,
          quantityReference: qtyRef,
          batchId: primaryBatch?.id,
          batchNumber: primaryBatch?.batchNumber,
          expiryDate: primaryBatch?.expiryDate,
          isAmountMode: Boolean(c.isAmountMode),
          customTotal: c.customTotal,
        };
      }),
      subtotal,
      tax: taxAmount,
      discount: discountAmount,
      total,
      paymentMethod: payMethod,
      amountGiven: finalAmountGiven,
      change: change,
      customerName: customerName.trim() || (isCredit ? "Client Crédit" : undefined),
      customerPhone: customerPhone.trim() || undefined,
      dueDate: isCredit && dueDate ? dueDate : undefined,
      amountPaid: deposit,
      remainingAmount: remaining,
      paymentStatus: status,
      payments: initialPayments,
      createdAt: now,
      userId: user?.id,
    };

    if (subscription?.isExpired) {
      notifyPos(
        "error",
        "L'abonnement de votre boutique est expiré. L'encaissement est bloqué jusqu'au renouvellement."
      );
      return;
    }
    dispatch({ type: "COMPLETE_SALE", payload: sale });
    setLastSale(sale);
    setDiscountValue("");
    setDiscountType("percent");
    setAmountGiven("");
    setCustomerName("");
    setCustomerPhone("");
    setDownPayment("");
    setDueDate("");
    setShowSuccess(true);
  };

  const handleCreateQuoteFromCart = () => {
    if (cart.length === 0) return;
    const now = new Date();
    const quoteId = generateClientUUID();
    const quoteNumber = `DEV-${now.getFullYear()}-${String((state.quotes || []).length + 1).padStart(3, "0")}`;
    const validityDate = new Date(now.getTime() + 15 * 24 * 3600 * 1000).toISOString().split("T")[0];

    const quoteItems: QuoteItem[] = cart.map((c, idx) => {
      let unitPrice = c.product.price;
      let unitMultiplier = 1;
      let unitName = (c.selectedUnit && c.selectedUnit.multiplier !== 1) ? c.selectedUnit.name : "Unité";

      if (c.selectedUnit) {
        unitName = c.selectedUnit.name;
        unitMultiplier = c.selectedUnit.multiplier;
        if (c.selectedUnit.price && c.selectedUnit.price > 0) unitPrice = c.selectedUnit.price;
        else unitPrice = c.product.price * c.selectedUnit.multiplier;
      }
      if (c.unitPrice !== undefined && c.unitPrice > 0) {
        unitPrice = c.unitPrice;
      }

      const total = c.customTotal !== undefined ? c.customTotal : (unitPrice * c.quantity);

      return {
        id: `${quoteId}_item_${idx + 1}`,
        quoteId,
        productId: c.product.id,
        productName: c.product.name,
        quantity: c.quantity,
        unitPrice,
        total,
        unitName,
        unitMultiplier,
      };
    });

    const quoteSubtotal = quoteItems.reduce((sum, it) => sum + it.total, 0);

    const quote: Quote = {
      id: quoteId,
      storeId: activeStore?.id || "",
      userId: null,
      quoteNumber,
      customerName: customerName.trim() || "Client Devis",
      customerPhone: customerPhone.trim() || null,
      subtotal: quoteSubtotal,
      tax: 0,
      discount: discountAmount,
      total: Math.max(0, quoteSubtotal - discountAmount),
      status: "draft",
      validityDate,
      notes: "Devis généré depuis la caisse.",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      items: quoteItems,
    };

    dispatch({ type: "ADD_QUOTE", payload: quote });
    dispatch({ type: "CLEAR_CART" });
    notifyPos(
      "success",
      `Devis ${quoteNumber} créé avec succès ! Retrouvez-le dans l'onglet Devis & Proforma.`
    );
  };

  const handlePrint = () => {
    setTimeout(() => window.print(), 300);
  };

  const handleDownloadReceipt = async () => {
    if (!receiptRef.current || !lastSale || isDownloadingReceipt) return;
    setIsDownloadingReceipt(true);
    try {
      await exportElementToPdf(receiptRef.current, {
        filename: `recu_${lastSale.id}.pdf`,
        widthPx: 300,
        pdfFormat: [80, 200],
        scale: 1.5,
      });
    } catch (e) {
      console.error("Erreur génération PDF reçu:", e);
      notifyPos(
        "error",
        "La génération du PDF du reçu a échoué. Vous pouvez utiliser le bouton Imprimer."
      );
    } finally {
      setIsDownloadingReceipt(false);
    }
  };

  const handleDownloadInvoice = async () => {
    if (!invoiceRef.current || !lastSale || isDownloadingInvoice) return;
    setIsDownloadingInvoice(true);
    try {
      await exportElementToPdf(invoiceRef.current, {
        filename: `facture_${lastSale.id}.pdf`,
        widthPx: 794,
        pdfFormat: "a4",
        scale: 1.5,
      });
    } catch (e) {
      console.error("Erreur génération PDF facture:", e);
      notifyPos(
        "error",
        "La génération du PDF de la facture a échoué. Vous pouvez utiliser le bouton Imprimer la Facture."
      );
    } finally {
      setIsDownloadingInvoice(false);
    }
  };

  const handleStartSession = async () => {
    const val = Number(openingAmountInput) || 0;
    const name = getCashierInfo().name;
    await openCashSession(val, name);
    setShowOpenModal(false);
  };

  const handleConfirmClose = async () => {
    if (closingAmountInput === "") return;
    setIsClosingSubmitting(true);
    try {
      const realAmount = Number(closingAmountInput);
      const closed = await closeCashSession(realAmount, closingNotesInput);
      if (closed) {
        setSelectedZSession(closed);
        setShowCloseModal(false);
        setShowRapportZModal(true);
        setClosingAmountInput("");
        setClosingNotesInput("");
      }
    } finally {
      setIsClosingSubmitting(false);
    }
  };

  const handleDownloadRapportZ = async () => {
    if (!rapportZRef.current || !selectedZSession || isDownloadingRapportZ) return;
    setIsDownloadingRapportZ(true);
    try {
      await exportElementToPdf(rapportZRef.current, {
        filename: `rapport_Z_${selectedZSession.id}.pdf`,
        widthPx: 320,
        pdfFormat: [80, 260],
        scale: 1.5,
      });
      // Fermeture automatique du rapport après téléchargement réussi
      setTimeout(() => {
        setShowRapportZModal(false);
      }, 600);
    } catch (e) {
      console.error("Erreur PDF Rapport Z:", e);
      notifyPos(
        "error",
        "La génération du PDF du rapport a échoué. Vous pouvez utiliser le bouton Imprimer."
      );
    } finally {
      setIsDownloadingRapportZ(false);
    }
  };

  // Calcul dynamique en direct des ventes de la session / journée
  const currentSessionSales = useMemo(() => {
    if (!activeCashSession) return [];
    return getSalesForSession(activeCashSession, state?.sales || [], cashSessions || []);
  }, [activeCashSession, state?.sales, cashSessions]);

  const currentSessionStats = useMemo(() => {
    return getSessionStats(
      activeCashSession,
      state?.sales || [],
      cashSessions || [],
      state?.saleReturns || [],
      state?.saleRefundPayouts || []
    );
  }, [activeCashSession, state?.sales, cashSessions, state?.saleReturns, state?.saleRefundPayouts]);

  const selectedZStats = useMemo(() => {
    if (!selectedZSession) return null;
    return getSessionStats(
      selectedZSession,
      state?.sales || [],
      cashSessions || [],
      state?.saleReturns || [],
      state?.saleRefundPayouts || []
    );
  }, [selectedZSession, state?.sales, cashSessions, state?.saleReturns, state?.saleRefundPayouts]);

  const calculatedDifference = useMemo(() => {
    if (!activeCashSession || closingAmountInput === "") return 0;
    return Number(closingAmountInput) - currentSessionStats.expectedCashInDrawer;
  }, [activeCashSession, closingAmountInput, currentSessionStats.expectedCashInDrawer]);

  // Créances clients à échéance aujourd'hui ou en retard de paiement
  const todayDueDebts = useMemo(() => {
    const todayStr = new Date().toISOString().split("T")[0];
    return (state?.sales || []).filter((s) => {
      if (s.paymentMethod !== "credit") return false;
      const remaining = s.remainingAmount ?? (s.total - (s.amountPaid || 0));
      if (remaining <= 0) return false;
      if (!s.dueDate) return false;
      const dueStr = s.dueDate.split("T")[0];
      return dueStr <= todayStr;
    });
  }, [state?.sales]);

  return (
    <div className="flex flex-col gap-4 animate-fade-in">
      {posNotice && (
        <div
          className={`print:hidden w-full rounded-2xl border px-4 py-3 text-xs font-bold flex items-center justify-between gap-3 shadow-sm ${
            posNotice.type === "error"
              ? "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300"
              : posNotice.type === "success"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300"
          }`}
        >
          <span className="flex items-center gap-2">
            {posNotice.type === "success" ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0" />
            )}
            <span>{posNotice.text}</span>
          </span>
          <button
            type="button"
            onClick={() => setPosNotice(null)}
            className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Cash Session Status Banner */}
      <div className="w-full flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-2xl border border-border/50 bg-card/90 shadow-xs print:hidden">
        <div className="flex items-center gap-3">
          {activeCashSession ? (
            <div className="flex items-center gap-2 flex-wrap">
              <span className="relative flex h-3 w-3">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-3 w-3 bg-emerald-500"></span>
              </span>
              <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400">
                Caisse Active : {getCashierDisplayName(activeCashSession.cashierName)}
              </span>
              <span className="text-xs text-muted-foreground">•</span>
              <span className="text-xs text-muted-foreground">
                Fond initial : <strong className="text-foreground font-semibold">{formatPrice(currentSessionStats.opening)}</strong>
              </span>
              <span className="text-xs text-muted-foreground">•</span>
              <span className="text-xs text-muted-foreground">
                Espèces tiroir : <strong className="text-foreground font-semibold">{formatPrice(currentSessionStats.expectedCashInDrawer)}</strong>
              </span>
              <span className="text-xs text-muted-foreground hidden sm:inline">•</span>
              <span className="text-xs text-muted-foreground hidden sm:inline">
                Total Ventes : <strong className="text-primary font-semibold">{formatPrice(currentSessionStats.total)} ({currentSessionStats.count} v.)</strong>
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
              <Lock className="h-4 w-4" />
              <span className="text-xs font-bold">Caisse Clôturée — Compteur à 0 (Prêt pour prochaine ouverture)</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* Indicateur Réseau 4 états & Centre de Synchronisation Offline-First */}
          <NetworkStatusPill onClick={() => setShowSyncCenter(true)} />

          {activeCashSession ? (
            <>
              <button
                type="button"
                onClick={() => setShowRapportXModal(true)}
                className="px-3 py-1.5 rounded-xl border border-border/60 hover:bg-secondary text-xs font-semibold flex items-center gap-1.5 transition-colors"
                title="Consulter le récapitulatif provisoire"
              >
                <FileText className="h-3.5 w-3.5 text-primary" />
                Point d&apos;étape (Rapport X)
              </button>
              <button
                type="button"
                onClick={() => {
                  setClosingAmountInput("");
                  setClosingNotesInput("");
                  setShowCloseModal(true);
                }}
                className="px-3 py-1.5 rounded-xl bg-destructive/10 text-destructive hover:bg-destructive/20 text-xs font-bold flex items-center gap-1.5 transition-colors"
              >
                <Lock className="h-3.5 w-3.5" />
                Clôturer la caisse (Rapport Z)
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => {
                setOpeningAmountInput(0);
                setShowOpenModal(true);
              }}
              className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 transition-all shadow-sm"
            >
              <Unlock className="h-3.5 w-3.5" />
              Ouvrir la caisse
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowHistoryModal(true)}
            className="px-3 py-1.5 rounded-xl border border-border/60 hover:bg-secondary text-xs font-medium text-muted-foreground hover:text-foreground flex items-center gap-1.5 transition-colors"
            title="Consulter les clôtures passées"
          >
            <History className="h-3.5 w-3.5" />
            Historique Z
          </button>

          {(role === "admin" || state.settings.allowCashierReturns) && (
            <button
              type="button"
              onClick={() => setShowReturnsDrawerModal(true)}
              className="px-3 py-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center gap-1.5 transition-colors"
              title="Retours, annulations et remboursements"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Retours
            </button>
          )}

          {role === "cashier" && (
            <button
              type="button"
              onClick={() => {
                if (window.confirm("Voulez-vous verrouiller le poste de caisse et changer d'utilisateur ?")) {
                  try {
                    sessionStorage.removeItem("cashier_viewed_dashboard");
                    sessionStorage.removeItem("prompted_open_cash_session");
                  } catch {}
                  signOut();
                }
              }}
              className="px-3 py-1.5 rounded-xl border border-amber-500/30 hover:bg-amber-500/10 text-amber-600 dark:text-amber-400 text-xs font-semibold flex items-center gap-1.5 transition-colors"
              title="Verrouiller la caisse et changer de caissier"
            >
              <Lock className="h-3.5 w-3.5" />
              <span>Verrouiller / Quitter</span>
            </button>
          )}
        </div>
      </div>

      {/* Notification proactive pour le caissier : Créances à échéance aujourd'hui */}
      {todayDueDebts.length > 0 && (
        <div className="w-full rounded-2xl bg-gradient-to-r from-amber-500/15 via-amber-500/10 to-rose-500/15 border-2 border-amber-500/40 p-4 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-fade-in print:hidden">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-2xl bg-amber-500/20 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <Clock className="h-5 w-5 animate-pulse" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <p className="text-xs font-black text-foreground uppercase tracking-wider">
                  Règlements de créances attendus ({todayDueDebts.length})
                </p>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-500 text-white animate-pulse">
                  Échéance du jour
                </span>
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                {todayDueDebts.map(d => d.customerName || "Client").slice(0, 3).join(", ")}
                {todayDueDebts.length > 3 ? ` et ${todayDueDebts.length - 3} autre(s)` : ""}
                {" • "}
                Total restant dû : <strong className="text-foreground">{formatPrice(todayDueDebts.reduce((sum, d) => sum + (d.remainingAmount ?? (d.total - (d.amountPaid || 0))), 0))}</strong>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {todayDueDebts.length === 1 ? (
              <button
                type="button"
                onClick={() => handleOpenWhatsAppReminder(todayDueDebts[0])}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition-all shadow-md flex items-center gap-2 cursor-pointer hover:shadow-emerald-600/25"
                title="Envoyer directement le rappel WhatsApp"
              >
                <MessageCircle className="h-4 w-4" />
                <span>Relancer {todayDueDebts[0].customerName || "le client"} sur WhatsApp</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setShowDueDebtsModal(true)}
                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs transition-all shadow-md flex items-center gap-2 cursor-pointer hover:shadow-amber-600/25"
              >
                <Clock className="h-4 w-4" />
                <span>Consulter les relances ({todayDueDebts.length})</span>
              </button>
            )}
          </div>
        </div>
      )}

      <div className="flex flex-col lg:flex-row gap-5 lg:h-[calc(100vh-12.5rem)] min-h-[560px]">
      {/* Left Panel - Product Selection */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden lg:h-full h-[50vh]">
        {/* Search & Filters */}
        <div className="flex flex-col gap-3 mb-4">
          <div className="flex items-center gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <input
                type="text"
                placeholder="Rechercher ou scanner code-barres..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && search.trim()) {
                    const query = search.trim().toLowerCase();
                    // 1. Priorité au code-barres de carton/unité secondaire
                    if (isMultiUnits) {
                      for (const prod of state.products) {
                        const matchedUnit = (prod.units || []).find((u) => u.barcode && u.barcode.toLowerCase() === query);
                        if (matchedUnit) {
                          dispatch({ type: 'ADD_TO_CART', payload: { product: prod, selectedUnit: matchedUnit } });
                          setSearch('');
                          e.preventDefault();
                          return;
                        }
                      }
                    }
                    // 2. Correspondance SKU ou code-barres direct du produit
                    const matchedProd = state.products.find((p) => p.sku && p.sku.toLowerCase() === query);
                    if (matchedProd) {
                      dispatch({ type: 'ADD_TO_CART', payload: matchedProd });
                      setSearch('');
                      e.preventDefault();
                      return;
                    }
                  }
                }}
                className="w-full rounded-xl border border-border/60 bg-secondary/30 py-2.5 pl-10 pr-4 text-base sm:text-sm placeholder:text-muted-foreground/60 focus:border-primary/40 focus:bg-background focus:outline-none focus:ring-2 focus:ring-primary/20 transition-all"
                autoFocus
              />
            </div>
          </div>
          <div className="flex gap-2 overflow-x-auto no-scrollbar py-1 w-full">
            {allCategories.map((cat) => (
              <button
                key={cat}
                onClick={() => setCategoryFilter(cat)}
                className={`whitespace-nowrap rounded-full px-3.5 py-1.5 text-xs font-medium transition-all ${
                  categoryFilter === cat
                    ? "bg-primary text-primary-foreground shadow-sm"
                    : "bg-secondary/50 text-muted-foreground hover:bg-secondary"
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {/* Products Grid */}
        <div className="flex-1 overflow-y-auto no-scrollbar pb-6">
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
            {filteredProducts.map((p) => {
              const inCart = cart.find((c) => c.product.id === p.id);
              return (
                <button
                  key={p.id}
                  onClick={() => dispatch({ type: "ADD_TO_CART", payload: p })}
                  className={`group relative flex flex-col items-center gap-2 rounded-2xl border p-4 text-center transition-all hover-lift ${
                    inCart
                      ? "border-primary/40 bg-primary/5 shadow-sm"
                      : "border-border/40 bg-card hover:border-primary/20"
                  }`}
                >
                  <ProductAvatar name={p.name} size="lg" className="mb-1 group-hover:scale-110 transition-transform" />
                  <p className="text-xs font-semibold truncate w-full">{p.name}</p>
                  <p className="text-sm font-bold text-primary">
                    {formatPrice(p.price)}
                    <span className="text-[10px] font-normal text-muted-foreground ml-0.5">/{p.unit || "u"}</span>
                  </p>
                  <div className="flex flex-col items-center justify-center gap-0.5">
                    {(() => {
                      const decomp = formatDecomposedStock(p.stock, p.unit, p.units);
                      return (
                        <>
                          <div className="flex items-center justify-center gap-1">
                            <p className={`text-[10px] font-medium ${p.stock <= 0 ? (state.settings?.allowNegativeStock ? "text-amber-500 font-bold" : "text-destructive font-bold") : "text-muted-foreground"}`}>
                              Stock: {p.stock.toLocaleString("fr-FR", { maximumFractionDigits: 3 })} {p.unit || ""}
                            </p>
                            {p.stock <= 0 && (
                              <span className={`text-[9px] px-1 py-0.2 rounded font-semibold ${state.settings?.allowNegativeStock ? "bg-amber-500/10 text-amber-600" : "bg-destructive/10 text-destructive"}`}>
                                {p.stock === 0 ? "Épuisé" : "Différé"}
                              </span>
                            )}
                          </div>
                          {decomp.hasWholesaleFormat && decomp.wholesalePacks > 0 && (
                            <span className="text-[8px] font-semibold text-primary truncate max-w-[120px]" title={decomp.fullSummary}>
                              {decomp.decomposedText}
                            </span>
                          )}
                        </>
                      );
                    })()}
                    {(() => {
                      const prodBatches = (state.batches || [])
                        .filter((b) => b.productId === p.id && b.currentQuantity > 0)
                        .sort((a, b) => new Date(a.expiryDate).getTime() - new Date(b.expiryDate).getTime());
                      if (prodBatches.length === 0) return null;
                      const nearest = prodBatches[0];
                      const now = new Date();
                      now.setHours(0, 0, 0, 0);
                      const exp = new Date(nearest.expiryDate);
                      exp.setHours(0, 0, 0, 0);
                      const diffDays = Math.ceil((exp.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
                      if (diffDays < 0) {
                        return <span className="text-[8px] font-bold text-red-600 bg-red-500/10 px-1 rounded animate-pulse">🚨 Périmé ({Math.abs(diffDays)}j)</span>;
                      }
                      if (diffDays === 0) {
                        return <span className="text-[8px] font-bold text-red-600 bg-red-500/10 px-1 rounded animate-pulse">🚨 Expire AUJ.</span>;
                      }
                      if (diffDays <= 3) {
                        return <span className="text-[8px] font-bold text-red-600 bg-red-500/10 px-1 rounded">⚠️ Exp: {diffDays}j</span>;
                      }
                      if (diffDays <= 7) {
                        return <span className="text-[8px] font-bold text-orange-600 bg-orange-500/10 px-1 rounded">⚠️ Exp: {diffDays}j</span>;
                      }
                      if (diffDays <= 30) {
                        return <span className="text-[8px] font-semibold text-amber-600 bg-amber-500/10 px-1 rounded">⏰ Exp: {diffDays}j</span>;
                      }
                      if (diffDays <= 60) {
                        return <span className="text-[8px] font-medium text-amber-600 bg-amber-500/10 px-1 rounded">📅 Exp: 2 mois</span>;
                      }
                      if (diffDays <= 90) {
                        return <span className="text-[8px] font-medium text-blue-600 bg-blue-500/10 px-1 rounded">ℹ️ Exp: 3 mois</span>;
                      }
                      return null;
                    })()}
                  </div>
                  {inCart && (
                    <span className="absolute -top-1.5 -right-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-white shadow-sm">
                      {inCart.quantity}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {filteredProducts.length === 0 && (
            <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
              <ShoppingCart className="h-12 w-12 mb-3 opacity-30" />
              <p className="text-sm">Aucun article trouvé</p>
            </div>
          )}
        </div>
      </div>

      {/* Right Panel - Cart & Checkout */}
      <div className="w-full lg:w-[410px] xl:w-[430px] shrink-0 flex flex-col rounded-2xl border border-border/40 bg-card h-full max-h-full overflow-hidden shadow-sm">
        {/* Cart Header */}
        <div className="flex items-center justify-between border-b border-border/40 px-4 py-3 bg-card shrink-0">
          <div className="flex items-center gap-2">
            <ShoppingCart className="h-4.5 w-4.5 text-primary" />
            <h2 className="text-sm font-bold">Panier</h2>
            {cart.length > 0 && (
              <span className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-primary/10 px-1.5 text-[10px] font-bold text-primary">
                {cart.reduce((s, c) => s + c.quantity, 0)} {cart.reduce((s, c) => s + c.quantity, 0) > 1 ? "articles" : "article"}
              </span>
            )}
          </div>
          {cart.length > 0 && (
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={handleCreateQuoteFromCart}
                className="text-xs text-primary hover:underline font-semibold flex items-center gap-1"
                title="Générer un devis ou facture proforma à partir de ce panier"
              >
                <FileText className="h-3.5 w-3.5" />
                Créer Devis
              </button>
              <button
                type="button"
                onClick={() => dispatch({ type: "CLEAR_CART" })}
                className="text-xs text-destructive hover:underline font-medium"
              >
                Vider
              </button>
            </div>
          )}
        </div>

        {/* Cart Items - Zone avec hauteur garantie et défilement fluide */}
        <div className="flex-1 min-h-[140px] overflow-y-auto px-4 py-2.5 space-y-2 no-scrollbar">
          {cart.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full py-8 text-muted-foreground text-center">
              <ShoppingCart className="h-10 w-10 mb-2 opacity-20" />
              <p className="text-xs font-semibold">Votre panier est vide</p>
              <p className="text-[10px] text-muted-foreground/80 mt-0.5">Cliquez sur un article à gauche pour l'ajouter</p>
            </div>
          ) : (
            cart.map((item) => {
              const effectivePrice = item.unitPrice ?? (item.selectedUnit ? (item.selectedUnit.price ?? (item.product.price * item.selectedUnit.multiplier)) : item.product.price);
              const lineTotal = item.customTotal !== undefined ? item.customTotal : Math.round(effectivePrice * item.quantity);
              const isAmount = Boolean(item.isAmountMode);
              const unitLabel = item.selectedUnit?.name || item.product.unit || "unité";
              const mult = item.selectedUnit?.multiplier ?? 1;
              const refNeeded = item.quantity * mult;
              const allowNegative = Boolean(state.settings?.allowNegativeStock);

              return (
                <div
                  key={item.product.id + (item.selectedUnit?.id ? "_" + item.selectedUnit.id : "_ref")}
                  className="rounded-2xl bg-secondary/30 p-2.5 border border-border/40 hover:border-border/70 transition-colors animate-scale-in space-y-2"
                >
                  {/* Ligne 1 : Avatar + Nom produit + Prix total ligne + Poubelle */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <ProductAvatar name={item.product.name} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold truncate text-foreground leading-tight" title={item.product.name}>
                          {item.product.name}
                        </p>
                        {(!isMultiUnits || !item.product.units || item.product.units.length === 0) && (
                          <p className="text-[10px] text-muted-foreground mt-0.5">
                            {formatPrice(item.product.price)} / {item.product.unit || "unité"}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <p className="text-xs font-black text-primary">
                        {formatPrice(lineTotal)}
                      </p>
                      <button
                        type="button"
                        onClick={() => dispatch({
                          type: "REMOVE_FROM_CART",
                          payload: { productId: item.product.id, unitId: item.selectedUnit?.id }
                        })}
                        className="p-1 hover:bg-destructive/10 text-muted-foreground hover:text-destructive rounded-md transition-colors"
                        title="Retirer cet article du panier"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Ligne 2 : Sélecteur de format (Gros / Détail) à gauche + Contrôles quantité / montant à droite */}
                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/20">
                    {/* Format ou Unité */}
                    <div className="min-w-0 flex-1">
                      {isMultiUnits && item.product.units && item.product.units.length > 0 ? (
                        <select
                          value={item.selectedUnit?.id || "ref"}
                          onChange={(e) => {
                            const val = e.target.value;
                            const newUnit = val === "ref" ? undefined : item.product.units?.find((u) => u.id === val);
                            dispatch({
                              type: "UPDATE_CART_UNIT",
                              payload: {
                                productId: item.product.id,
                                oldUnitId: item.selectedUnit?.id,
                                selectedUnit: newUnit,
                              },
                            });
                          }}
                          className="w-full max-w-[150px] text-[11px] bg-background border border-border/60 rounded-md px-1.5 py-1 text-foreground font-semibold truncate focus:ring-1 focus:ring-primary/30 focus:outline-none"
                        >
                          <option value="ref">{item.product.unit || "Détail"} ({formatPrice(item.product.price)})</option>
                          {item.product.units.map((u) => {
                            const pPrice = u.price ?? (item.product.price * u.multiplier);
                            return (
                              <option key={u.id} value={u.id}>
                                {u.name} ({formatPrice(pPrice)})
                              </option>
                            );
                          })}
                        </select>
                      ) : (
                        <span className="text-[10px] text-muted-foreground">
                          {formatPrice(effectivePrice)}/{unitLabel}
                        </span>
                      )}
                    </div>

                    {/* Contrôles Quantité / Mode Montant */}
                    <div className="flex items-center gap-1 shrink-0">
                      {isAmount ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            step="5"
                            min="5"
                            placeholder="Montant"
                            value={item.customTotal !== undefined ? item.customTotal : lineTotal}
                            onChange={(e) => {
                              const raw = e.target.value;
                              if (raw === "") return;
                              const amount = parseFloat(raw);
                              if (!isNaN(amount) && amount > 0) {
                                const computedQty = Math.round((amount / effectivePrice) * 1000) / 1000;
                                dispatch({
                                  type: "UPDATE_CART_QTY",
                                  payload: {
                                    productId: item.product.id,
                                    unitId: item.selectedUnit?.id,
                                    quantity: computedQty,
                                    customTotal: amount,
                                    isAmountMode: true,
                                  },
                                });
                              }
                            }}
                            onFocus={(e) => e.target.select()}
                            className="w-16 h-7 text-center text-xs font-black rounded-lg border-2 border-primary bg-primary/10 text-primary focus:ring-2 focus:ring-primary/30 focus:outline-none"
                            title="Montant en FCFA"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              dispatch({
                                type: "UPDATE_CART_QTY",
                                payload: {
                                  productId: item.product.id,
                                  unitId: item.selectedUnit?.id,
                                  quantity: Math.max(0.1, item.quantity),
                                  customTotal: undefined,
                                  isAmountMode: false,
                                },
                              });
                            }}
                            className="text-[9px] text-primary hover:underline font-bold px-1"
                          >
                            Qté
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              const newQty = item.quantity <= 1 ? Math.max(0.1, Math.round((item.quantity - 0.1) * 10) / 10) : item.quantity - 1;
                              dispatch({
                                type: "UPDATE_CART_QTY",
                                payload: { productId: item.product.id, unitId: item.selectedUnit?.id, quantity: Math.round(newQty * 1000) / 1000, isAmountMode: false, customTotal: undefined },
                              });
                            }}
                            className="flex h-6 w-6 items-center justify-center rounded-md bg-secondary hover:bg-secondary/80 text-foreground transition-colors active:scale-95"
                            title="Diminuer la quantité"
                          >
                            <Minus className="h-3 w-3" />
                          </button>

                          <input
                            type="number"
                            step="any"
                            min="0.001"
                            value={item.quantity}
                            onChange={(e) => {
                              const raw = e.target.value;
                              if (raw === "") return;
                              const val = parseFloat(raw);
                              if (!isNaN(val) && val > 0) {
                                const finalQty = Math.round(val * 1000) / 1000;
                                dispatch({
                                  type: "UPDATE_CART_QTY",
                                  payload: { productId: item.product.id, unitId: item.selectedUnit?.id, quantity: finalQty, isAmountMode: false, customTotal: undefined },
                                });
                              }
                            }}
                            onFocus={(e) => e.target.select()}
                            className="w-11 h-6 text-center text-xs font-bold rounded-md border border-border/80 bg-background text-foreground focus:ring-1 focus:ring-primary focus:outline-none"
                            title="Quantité"
                          />

                          <button
                            type="button"
                            onClick={() => {
                              const newQty = item.quantity < 1 ? Math.round((item.quantity + 0.1) * 10) / 10 : item.quantity + 1;
                              dispatch({
                                type: "UPDATE_CART_QTY",
                                payload: { productId: item.product.id, unitId: item.selectedUnit?.id, quantity: Math.round(newQty * 1000) / 1000, isAmountMode: false, customTotal: undefined },
                              });
                            }}
                            className="flex h-6 w-6 items-center justify-center rounded-md bg-secondary hover:bg-secondary/80 text-foreground transition-colors active:scale-95"
                            title="Augmenter la quantité"
                          >
                            <Plus className="h-3 w-3" />
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              const currentTotal = Math.round(effectivePrice * item.quantity);
                              dispatch({
                                type: "UPDATE_CART_QTY",
                                payload: {
                                  productId: item.product.id,
                                  unitId: item.selectedUnit?.id,
                                  quantity: item.quantity,
                                  customTotal: currentTotal,
                                  isAmountMode: true,
                                },
                              });
                            }}
                            className="text-[10px] text-primary/80 hover:text-primary font-bold px-1.5 py-0.5 rounded hover:bg-primary/10 ml-0.5"
                            title="Vendre au montant (ex: 500 F)"
                          >
                            Montant
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Alerte stock éventuelle */}
                  {refNeeded > item.product.stock && (
                    <div className="pt-0.5">
                      {allowNegative ? (
                        <p className="text-[9px] text-blue-500 font-semibold">
                          ℹ️ Vente différée (Stock: {item.product.stock}, requis: {refNeeded})
                        </p>
                      ) : (
                        <p className="text-[9px] text-amber-500 font-semibold">
                          ⚠️ Stock dispo: {item.product.stock} (requis: {refNeeded})
                        </p>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Section Encaissement & Finalisation (Toujours visible si le panier contient des articles) */}
        {cart.length > 0 && (
          <div className="flex flex-col border-t border-border/40 bg-secondary/5 shrink-0">
            {/* Options intermédiaires compactes et défilantes si petit écran */}
            <div className="max-h-[220px] overflow-y-auto px-4 py-2.5 space-y-2.5 no-scrollbar">
              {/* Coordonnées Client : Nom & Téléphone (Accessibles pour toutes les ventes, comptant ou crédit) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="relative">
                  <User className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                  <input
                    type="text"
                    placeholder={payMethod === "credit" ? "Nom client (Requis crédit) *" : "Nom du client (optionnel)"}
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    className="w-full rounded-lg border border-border/50 bg-background pl-8 pr-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary/20 font-medium"
                  />
                </div>
                <div className="relative">
                  <Phone className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                  <input
                    type="tel"
                    placeholder={payMethod === "credit" ? "N° Tél / WhatsApp (Requis) *" : "N° Tél. client (optionnel)"}
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    className="w-full rounded-lg border border-border/50 bg-background pl-8 pr-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary/20 font-medium"
                  />
                </div>
              </div>

              {/* Remise commerciale compacte */}
              <div className="space-y-1.5 rounded-xl bg-secondary/30 p-2 border border-border/40">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1">
                    <Percent className="h-3 w-3 text-primary" /> Remise commerciale
                  </span>
                  <div className="flex rounded-md border border-border/60 bg-background overflow-hidden p-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setDiscountType("percent");
                        setDiscountValue("");
                      }}
                      className={`px-2 py-0.5 text-[9px] font-bold rounded transition-all ${
                        discountType === "percent"
                          ? "bg-primary text-primary-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      % Pourcentage
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDiscountType("fixed");
                        setDiscountValue("");
                      }}
                      className={`px-2 py-0.5 text-[9px] font-bold rounded transition-all ${
                        discountType === "fixed"
                          ? "bg-primary text-primary-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      FCFA Montant
                    </button>
                  </div>
                </div>

                {/* Saisie de la remise et raccourcis */}
                <div className="flex items-center gap-1.5">
                  <div className="relative flex-1">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-bold text-muted-foreground">
                      {discountType === "percent" ? "%" : state.settings.currency}
                    </span>
                    <input
                      type="number"
                      placeholder={discountType === "percent" ? "Taux (ex: 10)" : "Montant (ex: 2000)"}
                      value={discountValue}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (raw === "") {
                          setDiscountValue("");
                        } else {
                          const num = Number(raw);
                          if (discountType === "percent") {
                            setDiscountValue(Math.min(100, Math.max(0, num)));
                          } else {
                            setDiscountValue(Math.min(subtotal, Math.max(0, num)));
                          }
                        }
                      }}
                      className="w-full rounded-lg border border-border/40 bg-background pl-7 pr-2 py-1 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </div>

                  {discountType === "percent" && (
                    <div className="flex items-center gap-1 shrink-0">
                      {[5, 10, 15, 20].map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          onClick={() => setDiscountValue(pct)}
                          className={`px-1.5 py-1 rounded text-[10px] font-bold border transition-colors ${
                            discountValue === pct
                              ? "bg-primary text-primary-foreground border-primary"
                              : "border-border/60 bg-background hover:bg-secondary text-muted-foreground"
                          }`}
                        >
                          {pct}%
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {discountAmount > 0 && (
                  <p className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 flex items-center justify-between pt-0.5">
                    <span>Déduction calculée :</span>
                    <span>-{formatPrice(discountAmount)} {discountType === "percent" ? `(-${discountValue}%)` : ""}</span>
                  </p>
                )}
              </div>

              {/* Modes de paiement compacts */}
              <div className="grid grid-cols-4 gap-1.5">
                {paymentMethods
                  .filter((pm) => pm.id !== "credit" || (getModuleStatus ? getModuleStatus("debts") !== "disabled" : true))
                  .map((pm) => {
                  const Icon = pm.icon;
                  const isCreditLocked = pm.id === "credit" && !canOfferCredit;
                  return (
                    <button
                      key={pm.id}
                      type="button"
                      onClick={() => {
                        if (isCreditLocked) {
                          setSubModalOpen(true);
                        } else {
                          setPayMethod(pm.id);
                        }
                      }}
                      className={`relative flex items-center justify-center gap-1.5 rounded-xl border py-2 px-1 text-center transition-all ${
                        payMethod === pm.id
                          ? `${pm.color} border-current shadow-xs`
                          : "border-border/40 text-muted-foreground hover:bg-secondary"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span className="text-[10px] font-semibold truncate">{pm.label}</span>
                      {isCreditLocked && (
                        <span className="absolute -top-1.5 -right-1 px-1 py-0.2 rounded-full bg-amber-500 text-white text-[8px] font-black uppercase">
                          PRO
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Espèces perçues avec bouton Raccourci 'Montant Exact' */}
              {payMethod === "cash" && (
                <div className="flex items-center gap-1.5 animate-fade-in">
                  <div className="relative flex-1">
                    <Banknote className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                    <input
                      type="number"
                      placeholder="Espèces reçues..."
                      value={amountGiven}
                      onChange={(e) => setAmountGiven(e.target.value === "" ? "" : Number(e.target.value))}
                      className="w-full rounded-lg border border-border/40 bg-background pl-8 pr-2 py-1.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setAmountGiven(total)}
                    className="px-2.5 py-1.5 rounded-lg border border-border/60 bg-background hover:bg-secondary text-[10px] font-bold text-primary shrink-0 transition-colors"
                    title="Remplir directement avec le montant exact à payer"
                  >
                    Montant exact
                  </button>
                </div>
              )}

              {/* Vente à Crédit / Dette Client : Acompte & Téléphone */}
              {payMethod === "credit" && (
                <div className="p-2.5 rounded-xl bg-purple-500/10 border border-purple-500/30 space-y-2 animate-fade-in">
                  <div className="flex items-center justify-between text-[11px] font-bold text-purple-700 dark:text-purple-400">
                    <span className="flex items-center gap-1">
                      <BookOpen className="h-3.5 w-3.5" />
                      Vente à Crédit (Dette Client)
                    </span>
                    <span className="text-[10px] uppercase font-extrabold bg-purple-200 dark:bg-purple-900/60 px-1.5 py-0.5 rounded">
                      Carnet de dettes
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    <div>
                      <input
                        type="number"
                        placeholder="Acompte versé (FCFA)..."
                        value={downPayment}
                        onChange={(e) => {
                          const v = e.target.value;
                          setDownPayment(v === "" ? "" : Math.min(total, Math.max(0, Number(v))));
                        }}
                        className="w-full rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-purple-500/30 font-semibold"
                      />
                    </div>
                    <div>
                      <input
                        type="date"
                        title="Échéance remboursement (optionnel)"
                        value={dueDate}
                        onChange={(e) => setDueDate(e.target.value)}
                        className="w-full rounded-lg border border-border/50 bg-background px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-purple-500/30 font-medium text-muted-foreground"
                      />
                    </div>
                  </div>

                  <div className="flex justify-between items-center text-xs font-bold pt-1 border-t border-purple-500/20 text-purple-900 dark:text-purple-300">
                    <span>Reste dû par le client :</span>
                    <span className="text-sm font-black text-purple-700 dark:text-purple-400">
                      {formatPrice(Math.max(0, total - (downPayment !== "" ? Number(downPayment) : 0)))}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Pied de Panier Fixe (Totaux & Bouton Valider : Toujours visible sans défilement) */}
            <div className="border-t border-border/40 px-4 py-3 bg-card space-y-2.5 shadow-sm">
              <div className="space-y-1 text-xs">
                <div className="flex justify-between text-muted-foreground text-[11px]">
                  <span>Sous-total</span>
                  <span>{formatPrice(subtotal)}</span>
                </div>
                {discountAmount > 0 && (
                  <div className="flex justify-between text-emerald-600 dark:text-emerald-400 font-semibold text-[11px]">
                    <span>Remise {discountType === "percent" ? `(${discountValue}%)` : ""}</span>
                    <span>-{formatPrice(discountAmount)}</span>
                  </div>
                )}
                <div className="flex justify-between text-muted-foreground text-[11px]">
                  <span>TVA (0%)</span>
                  <span>0 {state.settings.currency}</span>
                </div>
                <div className="flex justify-between text-base font-extrabold pt-0.5 text-foreground">
                  <span>Total TTC à Payer</span>
                  <span className="text-primary text-lg">{formatPrice(total)}</span>
                </div>

                {payMethod === "cash" && amountGiven !== "" && Number(amountGiven) > 0 && (
                  <div className="flex justify-between text-xs font-bold pt-0.5 border-t border-border/20">
                    <span className="text-muted-foreground">Reliquat (Monnaie à rendre) :</span>
                    <span className={Number(amountGiven) >= total ? "text-emerald-600 dark:text-emerald-400 font-extrabold" : "text-destructive"}>
                      {Number(amountGiven) >= total ? formatPrice(Number(amountGiven) - total) : `Manque ${formatPrice(total - Number(amountGiven))}`}
                    </span>
                  </div>
                )}
              </div>

              {/* Bouton Valider la vente (Encaisser) : Grand, proéminent et toujours accessible */}
              <button
                type="button"
                onClick={handleCompleteSale}
                className="w-full flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-primary to-accent py-3 text-sm font-bold text-white hover:opacity-95 transition-all shadow-md glow-primary active:scale-[0.99]"
              >
                <Check className="h-5 w-5" />
                <span>Valider la vente — {formatPrice(total)}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Success toast */}
      {showSuccess && lastSale && (
        <div className="fixed bottom-6 right-6 z-50 flex items-center gap-3 rounded-2xl border border-accent/30 bg-accent/10 backdrop-blur-xl px-5 py-4 shadow-soft-lg animate-slide-in-up">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-accent text-white shrink-0">
            <Check className="h-5 w-5" />
          </div>
          <div>
            <p className="text-sm font-semibold">Vente enregistrée !</p>
            <p className="text-xs text-muted-foreground">{formatPrice(lastSale.total)} — {paymentMethods.find(p => p.id === lastSale.paymentMethod)?.label}</p>
          </div>
          <div className="flex gap-2 ml-4">
            <button
              onClick={() => handleOpenWhatsAppForSale(lastSale)}
              className="flex items-center gap-1.5 rounded-lg bg-emerald-500/20 px-3 py-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/30 transition-colors"
              title="Envoyer le ticket par WhatsApp"
            >
              <MessageCircle className="h-3.5 w-3.5" />
              WhatsApp
            </button>
            <button
              onClick={() => { setShowReceipt(true); setShowSuccess(false); }}
              className="flex items-center gap-1.5 rounded-lg bg-accent/20 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/30 transition-colors"
            >
              <Receipt className="h-3.5 w-3.5" />
              Reçu
            </button>
            {(!isModuleActive || isModuleActive("receipts_invoices")) && (
              <button
                onClick={() => { setShowInvoice(true); setShowSuccess(false); }}
                className="flex items-center gap-1.5 rounded-lg bg-primary/20 px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/30 transition-colors"
              >
                <FileText className="h-3.5 w-3.5" />
                Facture
              </button>
            )}
            <button onClick={() => setShowSuccess(false)} className="p-1 shrink-0">
              <X className="h-4 w-4 text-muted-foreground" />
            </button>
          </div>
        </div>
      )}

      {/* Receipt Modal (Ticket de Caisse 80mm — Modèle Professionnel Identique à la capture) */}
      {showReceipt && lastSale && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm animate-fade-in p-4" onClick={() => setShowReceipt(false)}>
          <div className="w-full max-w-sm rounded-2xl bg-white text-black p-5 shadow-2xl animate-scale-in max-h-[95vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="flex-1 overflow-y-auto pr-1">
              <div ref={receiptRef} className="receipt-printable bg-white text-black font-mono text-[11px] leading-relaxed p-4 border border-gray-200 rounded-xl shadow-xs">
                {/* Entête Boutique Centrée */}
                <div className="text-center pb-2">
                  {state.settings.logo && (
                    <img src={state.settings.logo} alt="Logo" crossOrigin="anonymous" className="w-12 h-12 object-contain mx-auto mb-1.5 rounded" />
                  )}
                  <h2 className="text-sm font-extrabold uppercase tracking-wider text-black">{state.settings.name || "BOUTIQUE"}</h2>
                  {(state.settings.city || state.settings.country) && (
                    <p className="text-[10px] text-gray-700 font-medium">
                      {state.settings.city}{state.settings.country ? `, ${state.settings.country}` : ""}
                    </p>
                  )}
                  {state.settings.phone && (
                    <p className="text-[10px] text-gray-700 font-medium">Tél : {state.settings.phone}</p>
                  )}
                  {state.settings.email && (
                    <p className="text-[9px] text-gray-600">{state.settings.email}</p>
                  )}
                </div>

                {/* Séparateur pointillé */}
                <div className="border-t border-dashed border-gray-400 my-2"></div>

                {/* Métadonnées du Ticket (Ticket n°, Date, Caissier, Client) */}
                <div className="space-y-1 text-[10px]">
                  <div className="flex justify-between items-center">
                    <span className="text-gray-700">Ticket n°</span>
                    <span className="font-bold text-black">BTQ-{lastSale.id.slice(0, 8).toUpperCase()}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-gray-700">Date</span>
                    <span className="font-medium text-black">
                      {new Date(lastSale.createdAt).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" })}{" "}
                      {new Date(lastSale.createdAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}
                    </span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-gray-700">Caissier</span>
                    <span className="font-medium text-black">
                      {getCashierInfo().name}
                    </span>
                  </div>
                  {getCashierInfo().phone && (
                    <div className="flex justify-between items-center">
                      <span className="text-gray-700">Tél. Caissier</span>
                      <span className="font-medium text-black">
                        {getCashierInfo().phone}
                      </span>
                    </div>
                  )}
                  {lastSale.customerName && (
                    <div className="flex justify-between items-center">
                      <span className="text-gray-700">Client</span>
                      <span className="font-semibold text-black">{lastSale.customerName}</span>
                    </div>
                  )}
                  {lastSale.customerPhone && (
                    <div className="flex justify-between items-center">
                      <span className="text-gray-700">Tél. Client</span>
                      <span className="font-semibold text-black">{lastSale.customerPhone}</span>
                    </div>
                  )}
                </div>

                {/* Séparateur pointillé */}
                <div className="border-t border-dashed border-gray-400 my-2"></div>

                {/* Tableau des Articles (Article, Qté, P.U., Total) */}
                <table className="w-full text-[10px] my-1">
                  <thead>
                    <tr className="border-b border-dashed border-gray-400 text-gray-800 font-bold">
                      <th className="text-left py-1 w-5/12 font-bold">Article</th>
                      <th className="text-center py-1 w-2/12 font-bold">Qté</th>
                      <th className="text-right py-1 w-2/12 font-bold">P.U.</th>
                      <th className="text-right py-1 w-3/12 font-bold">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lastSale.items.map((item, i) => (
                      <tr key={i} className="border-b border-dotted border-gray-200">
                        <td className="text-left py-1.5 font-medium text-black truncate max-w-[110px]" title={item.productName}>
                          {item.productName}
                          {item.unitName && item.unitName !== "Unité" && (
                            <span className="text-[9px] text-gray-500 block">({item.unitName})</span>
                          )}
                          {item.batchNumber && (
                            <span className="text-[8px] text-gray-500 block font-mono">
                              Lot: {item.batchNumber} {item.expiryDate ? `• Exp: ${new Date(item.expiryDate).toLocaleDateString("fr-FR")}` : ""}
                            </span>
                          )}
                        </td>
                        <td className="text-center py-1.5 text-black font-semibold">{item.quantity}</td>
                        <td className="text-right py-1.5 text-gray-700">{new Intl.NumberFormat("fr-FR").format(item.unitPrice)}</td>
                        <td className="text-right py-1.5 font-bold text-black">{new Intl.NumberFormat("fr-FR").format(item.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                {/* Séparateur pointillé */}
                <div className="border-t border-dashed border-gray-400 my-2"></div>

                {/* Totaux & Remise */}
                <div className="space-y-1 text-[10px]">
                  {lastSale.discount > 0 && (
                    <>
                      <div className="flex justify-between items-center text-gray-700">
                        <span>Sous-total</span>
                        <span>{new Intl.NumberFormat("fr-FR").format(lastSale.subtotal)} {state.settings.currency}</span>
                      </div>
                      <div className="flex justify-between items-center text-emerald-700 font-semibold">
                        <span>Remise</span>
                        <span>-{new Intl.NumberFormat("fr-FR").format(lastSale.discount)} {state.settings.currency}</span>
                      </div>
                      <div className="border-t border-dashed border-gray-300 my-1"></div>
                    </>
                  )}

                  <div className="flex justify-between items-center text-gray-700">
                    <span>TVA (0%)</span>
                    <span>0 {state.settings.currency}</span>
                  </div>

                  <div className="border-t border-dashed border-gray-300 my-1"></div>

                  <div className="flex justify-between items-baseline text-xs font-black text-black py-0.5">
                    <span className="tracking-wider">TOTAL TTC</span>
                    <span className="text-sm font-extrabold">{new Intl.NumberFormat("fr-FR").format(lastSale.total)} {state.settings.currency}</span>
                  </div>
                </div>

                {/* Séparateur pointillé */}
                <div className="border-t border-dashed border-gray-400 my-2"></div>

                {/* Détails Paiement (Paiement, Reçu, Monnaie rendue) */}
                <div className="space-y-1 text-[10px]">
                  <div className="flex justify-between items-center">
                    <span className="text-gray-700">Paiement</span>
                    <span className="font-semibold text-black">
                      {paymentMethods.find(p => p.id === lastSale.paymentMethod)?.label || "Espèces"}
                    </span>
                  </div>

                  {lastSale.paymentMethod === "credit" && (
                    <div className="mt-1.5 p-2 rounded-lg bg-purple-50 border border-purple-300 text-purple-900 font-bold space-y-1">
                      <div className="flex justify-between text-[10px]">
                        <span>Acompte versé :</span>
                        <span>{new Intl.NumberFormat("fr-FR").format(lastSale.amountPaid || 0)} {state.settings.currency}</span>
                      </div>
                      <div className="flex justify-between text-[11px] font-black text-purple-950 pt-1 border-t border-purple-200">
                        <span>RESTE À DEVOIR :</span>
                        <span>{new Intl.NumberFormat("fr-FR").format(lastSale.remainingAmount ?? 0)} {state.settings.currency}</span>
                      </div>
                    </div>
                  )}

                  {lastSale.paymentMethod === "cash" && (
                    <>
                      <div className="flex justify-between items-center">
                        <span className="text-gray-700">Reçu</span>
                        <span className="font-semibold text-black">
                          {new Intl.NumberFormat("fr-FR").format(lastSale.amountGiven && lastSale.amountGiven > 0 ? lastSale.amountGiven : lastSale.total)}
                        </span>
                      </div>
                      <div className="flex justify-between items-center font-bold text-black">
                        <span>Monnaie rendue</span>
                        <span>
                          {new Intl.NumberFormat("fr-FR").format(lastSale.amountGiven && lastSale.amountGiven > lastSale.total ? lastSale.amountGiven - lastSale.total : 0)}
                        </span>
                      </div>
                    </>
                  )}
                </div>

                {/* Séparateur pointillé */}
                <div className="border-t border-dashed border-gray-400 my-2"></div>

                {/* Message de fin centré */}
                <div className="text-center pt-2 space-y-1">
                  <p className="text-[11px] font-bold text-black">Merci de votre visite</p>
                  <p className="text-[9px] text-gray-500">À bientôt !</p>
                  <p className="text-[8px] text-gray-400 pt-1 border-t border-gray-100">MaBoutiquePro • Caisse Enregistreuse</p>
                </div>
              </div>
            </div>

            {/* Actions du Modal */}
            <div className="flex gap-2 mt-4 pt-3 border-t border-gray-200 print:hidden shrink-0">
              <button
                type="button"
                onClick={() => setShowReceipt(false)}
                className="flex-1 rounded-xl border border-gray-300 py-2.5 text-xs font-semibold text-gray-700 hover:bg-gray-100 transition-colors"
              >
                Fermer
              </button>
              <button
                type="button"
                onClick={() => handleOpenWhatsAppForSale(lastSale)}
                className="flex-1 flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 text-white py-2.5 text-xs font-bold hover:bg-emerald-700 transition-colors shadow-md"
                title="Partager ce ticket sur WhatsApp"
              >
                <MessageCircle className="h-3.5 w-3.5" />
                <span>WhatsApp</span>
              </button>
              <button
                type="button"
                disabled={isDownloadingReceipt}
                onClick={handleDownloadReceipt}
                className="flex-1 flex items-center justify-center gap-1.5 rounded-xl bg-gray-100 py-2.5 text-xs font-bold text-gray-800 hover:bg-gray-200 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isDownloadingReceipt ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-gray-700" />
                    <span>Patientez...</span>
                  </>
                ) : (
                  <>
                    <Download className="h-3.5 w-3.5" />
                    <span>Télécharger PDF</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handlePrint}
                className="flex-1 flex items-center justify-center gap-1.5 rounded-xl bg-primary text-white py-2.5 text-xs font-bold hover:opacity-90 transition-opacity shadow-md"
              >
                <Printer className="h-3.5 w-3.5" />
                Imprimer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Invoice Modal (Facture A4 — Modèle Corporate & Professionnel) */}
      {showInvoice && lastSale && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm animate-fade-in p-4 sm:p-8" onClick={() => setShowInvoice(false)}>
          <div className="w-full max-w-4xl max-h-[95vh] overflow-y-auto rounded-2xl bg-white text-black shadow-2xl animate-scale-in flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="flex-1 overflow-y-auto p-8 sm:p-12">
              <div ref={invoiceRef} className="invoice-printable bg-white text-gray-900 font-sans">
                {/* Entête Facture A4 avec badge et coordonnées */}
                <div className="flex flex-col sm:flex-row justify-between items-start border-b-2 border-primary/20 pb-6 mb-8 gap-4">
                  <div className="flex items-start gap-4">
                    {state.settings.logo ? (
                      <img src={state.settings.logo} alt="Logo" crossOrigin="anonymous" className="w-16 h-16 object-contain rounded-xl border border-gray-100 p-1" />
                    ) : (
                      <div className="w-16 h-16 rounded-xl bg-primary text-white font-black text-2xl flex items-center justify-center shrink-0 shadow-sm">
                        {state.settings.name ? state.settings.name.slice(0, 2).toUpperCase() : "BP"}
                      </div>
                    )}
                    <div>
                      <h2 className="text-2xl font-black text-gray-900 tracking-tight">{state.settings.name || "MABOUTIQUEPRO"}</h2>
                      <p className="text-xs text-gray-600 mt-1 font-medium">
                        {state.settings.city}{state.settings.country ? `, ${state.settings.country}` : ""}
                      </p>
                      <p className="text-xs text-gray-600 font-medium">
                        Tél : {state.settings.phone || "—"} {state.settings.email ? `• ${state.settings.email}` : ""}
                      </p>
                    </div>
                  </div>

                  {/* Bloc Numéro et Date de Facture */}
                  <div className="text-left sm:text-right">
                    <div className="flex flex-col sm:items-end gap-1 mb-2">
                      <div className="inline-block px-3 py-1 rounded-full bg-gray-900 text-white text-[11px] font-black tracking-wider uppercase">
                        FACTURE ACQUITTÉE
                      </div>
                      <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md">
                        RÉGIME : TVA 0% (FRANCHISE EN BASE)
                      </span>
                    </div>
                    <p className="text-lg font-black text-gray-900">N° FAC-{lastSale.id.slice(0, 8).toUpperCase()}</p>
                    <p className="text-xs text-gray-600 mt-0.5">
                      Date : <span className="font-semibold text-gray-900">{new Date(lastSale.createdAt).toLocaleDateString("fr-FR", { day: "2-digit", month: "long", year: "numeric" })}</span>
                    </p>
                    <p className="text-xs text-gray-500">
                      Heure : {new Date(lastSale.createdAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}
                    </p>
                  </div>
                </div>

                {/* Informations Client & Vendeur */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 rounded-xl bg-gray-50/80 border border-gray-200/80 mb-8">
                  <div>
                    <h3 className="text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-1">Client / Destinataire</h3>
                    <p className="text-sm font-extrabold text-gray-900">{lastSale.customerName || "Client au comptoir (Particulier)"}</p>
                    {lastSale.customerPhone && (
                      <p className="text-xs font-semibold text-gray-800 mt-0.5 flex items-center gap-1.5">
                        <Phone className="w-3 h-3 text-primary shrink-0" />
                        <span>Tél : {lastSale.customerPhone}</span>
                      </p>
                    )}
                    <p className="text-xs text-gray-500 mt-0.5">Vente directe au comptoir</p>
                  </div>
                  <div className="sm:text-right">
                    <h3 className="text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-1">Règlement & Émission</h3>
                    <p className="text-sm font-bold text-gray-900">
                      Mode : <span className="text-primary font-extrabold">{paymentMethods.find(p => p.id === lastSale.paymentMethod)?.label || "Espèces"}</span>
                    </p>
                    <p className="text-xs text-gray-500 mt-0.5">
                      Caissier : {getCashierInfo().name}
                    </p>
                    {getCashierInfo().phone && (
                      <p className="text-xs text-gray-500 mt-0.5">
                        Tél. Caissier : {getCashierInfo().phone}
                      </p>
                    )}
                  </div>
                </div>

                {/* Tableau Pro des Articles avec colonnes explicites HT, TVA et TTC */}
                <div className="border border-gray-300 rounded-xl overflow-hidden mb-8 shadow-xs">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-gray-100 text-gray-800 font-extrabold border-b border-gray-300 uppercase tracking-wider text-[11px]">
                      <tr>
                        <th className="py-3 px-3 w-10 text-center">#</th>
                        <th className="py-3 px-4">Désignation de l'article</th>
                        <th className="py-3 px-3 text-center w-16">Qté</th>
                        <th className="py-3 px-4 text-right w-28">P.U. (HT)</th>
                        <th className="py-3 px-3 text-center w-20">TVA</th>
                        <th className="py-3 px-4 text-right w-32">Total TTC</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200 text-gray-900">
                      {lastSale.items.map((item, i) => (
                        <tr key={i} className="hover:bg-gray-50/50 transition-colors">
                          <td className="py-3 px-3 text-center font-bold text-gray-400">{i + 1}</td>
                          <td className="py-3 px-4 font-semibold text-gray-900">
                            {item.productName}
                            {item.unitName && item.unitName !== "Unité" && (
                              <span className="text-xs text-primary font-medium ml-1.5">({item.unitName})</span>
                            )}
                            {item.batchNumber && (
                              <span className="text-[10px] text-gray-500 block font-mono">
                                Lot: {item.batchNumber} {item.expiryDate ? `• DLC: ${new Date(item.expiryDate).toLocaleDateString("fr-FR")}` : ""}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-3 text-center font-bold text-gray-900">{item.quantity}</td>
                          <td className="py-3 px-4 text-right text-gray-700 font-medium">
                            {new Intl.NumberFormat("fr-FR").format(item.unitPrice)} {state.settings.currency}
                          </td>
                          <td className="py-3 px-3 text-center font-bold text-emerald-700">0%</td>
                          <td className="py-3 px-4 text-right font-black text-gray-900">
                            {new Intl.NumberFormat("fr-FR").format(item.total)} {state.settings.currency}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Bloc Totaux & Signature */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-8 items-start mb-8">
                  {/* Cadre Cachet & Signature */}
                  <div className="border-2 border-dashed border-gray-300 rounded-xl p-5 text-center text-xs text-gray-600 h-44 flex flex-col justify-between bg-gray-50/40">
                    <p className="font-extrabold text-gray-800 uppercase tracking-wide">Cachet & Signature de la boutique</p>
                    <div className="py-2 text-[11px] text-gray-400 italic">Mention : Pour acquit et conformité</div>
                    <p className="text-[10px] text-gray-500 font-medium border-t border-gray-200 pt-2">Vente certifiée • MaBoutiquePro</p>
                  </div>

                  {/* Totaux financiers avec TVA 0 F et Total TTC ultra visibles */}
                  <div className="bg-gray-50 rounded-xl p-5 border-2 border-gray-200 space-y-3">
                    <div className="flex justify-between text-xs text-gray-700 font-semibold">
                      <span>Montant Total Brut (HT) :</span>
                      <span className="font-bold text-gray-900">{new Intl.NumberFormat("fr-FR").format(lastSale.subtotal)} {state.settings.currency}</span>
                    </div>

                    {lastSale.discount > 0 && (
                      <div className="flex justify-between text-xs text-emerald-700 font-bold">
                        <span>Remise commerciale accordée :</span>
                        <span>-{new Intl.NumberFormat("fr-FR").format(lastSale.discount)} {state.settings.currency}</span>
                      </div>
                    )}

                    {/* LIGNE TVA (0%) : 0 FCFA TRÈS CLAIRE ET ENCADRÉE */}
                    <div className="flex justify-between items-center text-xs font-bold text-gray-800 bg-white p-2.5 rounded-lg border border-gray-300 shadow-xs">
                      <span className="flex items-center gap-1.5 text-gray-700">
                        <span className="h-2 w-2 rounded-full bg-emerald-500 inline-block"></span>
                        TVA (0%) :
                      </span>
                      <span className="font-black text-gray-900">0 {state.settings.currency}</span>
                    </div>

                    {/* LIGNE TOTAL TTC EN GRAND ET ENCADRÉ NOIR CONTRASTÉ */}
                    <div className="pt-2">
                      <div className="bg-gray-900 text-white rounded-xl p-3.5 flex justify-between items-center shadow-sm">
                        <div>
                          <span className="text-[11px] font-black uppercase tracking-wider block text-gray-200">TOTAL TTC À PAYER</span>
                          <span className="text-[9px] text-gray-400">Toutes Taxes Comprises</span>
                        </div>
                        <span className="text-xl sm:text-2xl font-black text-white">
                          {new Intl.NumberFormat("fr-FR").format(lastSale.total)} {state.settings.currency}
                        </span>
                      </div>
                    </div>

                    {lastSale.paymentMethod === "credit" && (
                      <div className="pt-2 border-t-2 border-purple-200 text-xs text-purple-900 space-y-1.5 bg-purple-50/70 p-3 rounded-xl border border-purple-200">
                        <div className="flex justify-between font-bold">
                          <span>Modalité de règlement :</span>
                          <span className="uppercase text-purple-800">Vente à Crédit (Dette Client)</span>
                        </div>
                        <div className="flex justify-between text-gray-700">
                          <span>Acompte réglé ce jour :</span>
                          <span className="font-semibold">{new Intl.NumberFormat("fr-FR").format(lastSale.amountPaid || 0)} {state.settings.currency}</span>
                        </div>
                        <div className="flex justify-between text-sm font-black text-purple-950 pt-1 border-t border-purple-200">
                          <span>Reste dû par le client :</span>
                          <span>{new Intl.NumberFormat("fr-FR").format(lastSale.remainingAmount ?? 0)} {state.settings.currency}</span>
                        </div>
                        {lastSale.customerPhone && (
                          <div className="text-[10px] text-purple-700 font-medium pt-0.5">
                            Contact client : {lastSale.customerPhone}
                          </div>
                        )}
                      </div>
                    )}

                    {lastSale.paymentMethod === "cash" && lastSale.amountGiven !== undefined && lastSale.amountGiven > 0 && (
                      <div className="pt-2 border-t border-gray-200 text-[11px] text-gray-600 space-y-1">
                        <div className="flex justify-between">
                          <span>Espèces reçues :</span>
                          <span className="font-semibold">{new Intl.NumberFormat("fr-FR").format(lastSale.amountGiven)} {state.settings.currency}</span>
                        </div>
                        <div className="flex justify-between font-bold text-gray-900">
                          <span>Monnaie rendue :</span>
                          <span className="text-emerald-700">{new Intl.NumberFormat("fr-FR").format(Math.max(0, lastSale.amountGiven - lastSale.total))} {state.settings.currency}</span>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Bas de page légal */}
                <div className="border-t border-gray-200 pt-4 text-center text-xs text-gray-500 space-y-1">
                  <p className="font-semibold text-gray-700">Merci de votre confiance ! Les marchandises vendues ne sont ni reprises ni échangées.</p>
                  <p className="text-[10px] text-gray-400">Document certifié par MaBoutiquePro — maboutiquepro.app</p>
                </div>
              </div>
            </div>

            {/* Actions du Modal Facture */}
            <div className="flex gap-3 px-8 py-4 print:hidden border-t border-gray-200 bg-gray-50 shrink-0">
              <button
                type="button"
                onClick={() => setShowInvoice(false)}
                className="flex-1 rounded-xl border border-gray-300 py-3 text-xs font-semibold text-gray-700 hover:bg-gray-100 transition-colors"
              >
                Fermer
              </button>
              <button
                type="button"
                onClick={() => handleOpenWhatsAppForSale(lastSale)}
                className="flex-[1.5] flex items-center justify-center gap-2 rounded-xl bg-emerald-600 text-white py-3 text-xs font-bold hover:bg-emerald-700 transition-colors shadow-md"
                title="Partager cette facture sur WhatsApp"
              >
                <MessageCircle className="h-4 w-4" />
                <span>WhatsApp</span>
              </button>
              <button
                type="button"
                disabled={isDownloadingInvoice}
                onClick={handleDownloadInvoice}
                className="flex-[1.5] flex items-center justify-center gap-2 rounded-xl bg-gray-200 py-3 text-xs font-bold text-gray-800 hover:bg-gray-300 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isDownloadingInvoice ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin text-gray-800" />
                    <span>Génération PDF...</span>
                  </>
                ) : (
                  <>
                    <Download className="h-4 w-4" />
                    <span>Télécharger PDF (A4)</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handlePrint}
                className="flex-[1.5] flex items-center justify-center gap-2 rounded-xl bg-primary text-white py-3 text-xs font-bold hover:opacity-90 transition-opacity shadow-lg glow-primary"
              >
                <Printer className="h-4 w-4" />
                Imprimer la Facture
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* MODAL 1 : OUVERTURE DE CAISSE                                */}
      {/* ───────────────────────────────────────────────────────────── */}
      {showOpenModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-fade-in">
          <div className="bg-card border border-border/60 rounded-3xl p-6 w-full max-w-md shadow-2xl space-y-5 animate-scale-in">
            <div className="flex items-center justify-between pb-3 border-b border-border/40">
              <div className="flex items-center gap-2.5">
                <div className="h-10 w-10 rounded-2xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center">
                  <Unlock className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-foreground">Ouverture de caisse</h3>
                  <p className="text-xs text-muted-foreground">Initialisation du fond de tiroir</p>
                </div>
              </div>
              <button 
                onClick={() => setShowOpenModal(false)}
                className="h-8 w-8 rounded-full hover:bg-secondary flex items-center justify-center text-muted-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <label className="text-xs font-semibold text-muted-foreground block mb-1.5">
                  Caissier en service
                </label>
                <div className="p-3 rounded-xl bg-secondary/40 border border-border/40 text-sm font-bold text-foreground flex items-center gap-2">
                  <User className="h-4 w-4 text-primary" />
                  <span>{getCashierInfo().name}</span>
                  {getCashierInfo().phone && (
                    <span className="text-xs text-muted-foreground font-normal ml-auto">
                      ({getCashierInfo().phone})
                    </span>
                  )}
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-muted-foreground block mb-1.5">
                  Fond de caisse initial ({state.settings.currency})
                </label>
                <input
                  type="number"
                  placeholder="0"
                  value={openingAmountInput}
                  onChange={(e) => setOpeningAmountInput(e.target.value === "" ? "" : Number(e.target.value))}
                  className="w-full text-xl font-bold bg-secondary/50 border border-border/60 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-primary/50 text-foreground"
                  autoFocus
                />
                
                {/* Raccourcis rapides */}
                <div className="flex gap-2 mt-2.5 flex-wrap">
                  {[0, 5000, 10000, 20000, 50000].map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setOpeningAmountInput(amt)}
                      className={`px-2.5 py-1 text-xs rounded-lg border transition-colors ${
                        openingAmountInput === amt 
                          ? "bg-primary text-primary-foreground border-primary" 
                          : "border-border/60 hover:bg-secondary text-muted-foreground"
                      }`}
                    >
                      {amt === 0 ? "0 F" : formatPrice(amt)}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex gap-3 pt-3 border-t border-border/40">
              <button
                type="button"
                onClick={() => setShowOpenModal(false)}
                className="flex-1 py-2.5 rounded-xl border border-border/60 text-sm font-medium hover:bg-secondary transition-colors"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={handleStartSession}
                className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold transition-all shadow-md"
              >
                Valider l&apos;ouverture
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* MODAL 2 : CLÔTURE DE CAISSE (COMPTAGE & CALCUL D'ÉCART)        */}
      {/* ───────────────────────────────────────────────────────────── */}
      {showCloseModal && activeCashSession && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-fade-in overflow-y-auto">
          <div className="bg-card border border-border/60 rounded-3xl p-6 w-full max-w-lg shadow-2xl space-y-5 animate-scale-in my-8">
            <div className="flex items-center justify-between pb-3 border-b border-border/40">
              <div className="flex items-center gap-2.5">
                <div className="h-10 w-10 rounded-2xl bg-destructive/10 text-destructive flex items-center justify-center">
                  <Lock className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-foreground">Clôture de Caisse (Rapport Z)</h3>
                  <p className="text-xs text-muted-foreground">Comptage physique et certification de fin de shift</p>
                </div>
              </div>
              <button 
                onClick={() => setShowCloseModal(false)}
                className="h-8 w-8 rounded-full hover:bg-secondary flex items-center justify-center text-muted-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Récapitulatif attendu */}
            <div className="rounded-2xl bg-secondary/30 border border-border/40 p-4 space-y-2.5 text-xs">
              <div className="flex justify-between text-muted-foreground">
                <span>Fond de caisse initial</span>
                <span className="font-semibold text-foreground">{formatPrice(currentSessionStats.opening)}</span>
              </div>
              <div className="flex justify-between text-muted-foreground">
                <span>Ventes Espèces (Comptant)</span>
                <span className="font-semibold text-foreground">{formatPrice(currentSessionStats.cashSalesOnly)}</span>
              </div>
              {currentSessionStats.creditDeposits > 0 && (
                <div className="flex justify-between text-amber-600 dark:text-amber-400 font-medium">
                  <span>Acomptes Ventes à Crédit (Espèces)</span>
                  <span className="font-bold">+{formatPrice(currentSessionStats.creditDeposits)}</span>
                </div>
              )}
              {currentSessionStats.debtRecoveries > 0 && (
                <div className="flex justify-between text-emerald-600 dark:text-emerald-400 font-medium">
                  <span>Recouvrements Dettes (Espèces)</span>
                  <span className="font-bold">+{formatPrice(currentSessionStats.debtRecoveries)}</span>
                </div>
              )}
              <div className="flex justify-between text-muted-foreground font-semibold pt-1 border-t border-border/20">
                <span>Total Espèces Encaissées au Tiroir</span>
                <span className="font-bold text-foreground">+{formatPrice(currentSessionStats.cash)}</span>
              </div>
              <div className="flex justify-between text-muted-foreground">
                <span>Ventes Mobile Money</span>
                <span className="font-semibold text-foreground">{formatPrice(currentSessionStats.mm)}</span>
              </div>
              <div className="flex justify-between text-muted-foreground">
                <span>Ventes Carte</span>
                <span className="font-semibold text-foreground">{formatPrice(currentSessionStats.card)}</span>
              </div>
              {currentSessionStats.creditRemaining > 0 && (
                <div className="flex justify-between text-purple-600 dark:text-purple-400 text-[11px] pt-1 border-t border-border/20">
                  <span>Crédits en attente (Reste dû non perçu)</span>
                  <span className="font-bold">{formatPrice(currentSessionStats.creditRemaining)}</span>
                </div>
              )}
              <div className="pt-2 border-t border-border/40 flex justify-between font-bold text-sm">
                <span>Espèces Théoriques Attendues dans le tiroir</span>
                <span className="text-primary font-black">
                  {formatPrice(currentSessionStats.expectedCashInDrawer)}
                </span>
              </div>
            </div>

            {/* Saisie montant réel */}
            <div className="space-y-2">
              <label className="text-xs font-bold text-foreground flex items-center justify-between">
                <span>Espèces réelles comptées dans le tiroir ({state.settings.currency})</span>
                <span className="text-[10px] text-muted-foreground font-normal">Comptez vos billets et pièces</span>
              </label>
              <input
                type="number"
                placeholder="Ex: 50000"
                value={closingAmountInput}
                onChange={(e) => setClosingAmountInput(e.target.value === "" ? "" : Number(e.target.value))}
                className="w-full text-2xl font-black bg-secondary/50 border border-border/60 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-primary/50 text-foreground"
                autoFocus
              />

              {/* Indicateur d'Écart en temps réel */}
              {closingAmountInput !== "" && (
                <div className={`p-3.5 rounded-xl border flex items-center justify-between transition-all ${
                  calculatedDifference === 0 
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400"
                    : calculatedDifference > 0
                    ? "bg-blue-500/10 border-blue-500/30 text-blue-600 dark:text-blue-400"
                    : "bg-destructive/10 border-destructive/30 text-destructive"
                }`}>
                  <div className="flex items-center gap-2">
                    {calculatedDifference === 0 ? (
                      <CheckCircle2 className="h-5 w-5" />
                    ) : calculatedDifference > 0 ? (
                      <Check className="h-5 w-5" />
                    ) : (
                      <AlertTriangle className="h-5 w-5" />
                    )}
                    <div>
                      <p className="text-xs font-bold">
                        {calculatedDifference === 0 
                          ? "Caisse Juste (Aucun écart)" 
                          : calculatedDifference > 0 
                          ? "Excédent de caisse" 
                          : "Déficit de caisse (Manquant)"}
                      </p>
                      <p className="text-[10px] opacity-80">
                        {calculatedDifference === 0 
                          ? "Les montants théorique et réel correspondent exactement."
                          : calculatedDifference > 0 
                          ? "Le tiroir contient plus d'argent que prévu."
                          : "Attention : il manque de l'argent par rapport aux ventes saisies."}
                      </p>
                    </div>
                  </div>
                  <span className="text-base font-black">
                    {calculatedDifference > 0 ? "+" : ""}{formatPrice(calculatedDifference)}
                  </span>
                </div>
              )}
            </div>

            {/* Notes / Remarques */}
            <div>
              <label className="text-xs font-semibold text-muted-foreground block mb-1">
                Remarques / Observations (facultatif)
              </label>
              <textarea
                rows={2}
                placeholder="Ex: Monnaie manquante de 500 F due à une erreur de rendu..."
                value={closingNotesInput}
                onChange={(e) => setClosingNotesInput(e.target.value)}
                className="w-full bg-secondary/50 border border-border/50 rounded-xl p-3 text-xs focus:outline-none focus:ring-2 focus:ring-primary/50 text-foreground resize-none"
              />
            </div>

            <div className="flex gap-3 pt-3 border-t border-border/40">
              <button
                type="button"
                disabled={isClosingSubmitting}
                onClick={() => setShowCloseModal(false)}
                className="flex-1 py-2.5 rounded-xl border border-border/60 text-sm font-medium hover:bg-secondary transition-colors"
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={closingAmountInput === "" || isClosingSubmitting}
                onClick={handleConfirmClose}
                className="flex-[1.5] py-2.5 rounded-xl bg-destructive text-white hover:opacity-90 disabled:opacity-50 text-sm font-bold transition-all shadow-md flex items-center justify-center gap-2"
              >
                <ShieldCheck className="h-4 w-4" />
                {isClosingSubmitting ? "Clôture en cours..." : "Valider la Clôture & Voir Z"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* MODAL 3 : RAPPORT Z OFFICIEL D'IMPRESSION (TICKET THERMIQUE) */}
      {/* ───────────────────────────────────────────────────────────── */}
      {showRapportZModal && selectedZSession && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-fade-in overflow-y-auto">
          <div className="bg-white text-gray-900 rounded-3xl w-full max-w-sm shadow-2xl overflow-hidden my-8 animate-scale-in">
            {/* Header d'actions */}
            <div className="flex items-center justify-between p-4 border-b border-gray-100 bg-gray-50 print:hidden">
              <h3 className="text-sm font-bold text-gray-800">Rapport Z de Clôture</h3>
              <button 
                onClick={() => setShowRapportZModal(false)}
                className="h-8 w-8 rounded-full hover:bg-gray-200 flex items-center justify-center text-gray-500"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Document imprimable 80mm */}
            <div ref={rapportZRef} className="p-6 bg-white font-mono text-xs leading-relaxed">
              <div className="text-center pb-4 border-b border-dashed border-gray-400">
                <h2 className="text-base font-black uppercase tracking-wider">{state.settings.name}</h2>
                {state.settings.city && <p className="text-[11px] text-gray-600">{state.settings.city}, {state.settings.country}</p>}
                {state.settings.phone && <p className="text-[11px] text-gray-600">Tél: {state.settings.phone}</p>}
                <div className="mt-3 py-1 bg-gray-100 rounded text-center">
                  <p className="font-black text-sm uppercase tracking-widest">RAPPORT Z DE CLÔTURE</p>
                  <p className="text-[10px] text-gray-500">Document Officiel de Caisse</p>
                </div>
              </div>

              {/* Infos session */}
              <div className="py-3 border-b border-dashed border-gray-400 space-y-1 text-[11px]">
                <div className="flex justify-between">
                  <span>Caissier :</span>
                  <span className="font-bold">{selectedZSession.cashierName || "Caissier"}</span>
                </div>
                <div className="flex justify-between">
                  <span>Ouverture :</span>
                  <span>{new Date(selectedZSession.openedAt).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</span>
                </div>
                <div className="flex justify-between">
                  <span>Clôture :</span>
                  <span>{selectedZSession.closedAt ? new Date(selectedZSession.closedAt).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "N/A"}</span>
                </div>
                <div className="flex justify-between">
                  <span>Nombre Ventes :</span>
                  <span className="font-bold">{selectedZSession.totalSalesCount} transactions</span>
                </div>
              </div>

              {/* Détail financier */}
              <div className="py-3 border-b border-dashed border-gray-400 space-y-1.5 text-[11px]">
                <p className="font-bold text-[10px] uppercase text-gray-500">Recettes par Mode :</p>
                <div className="flex justify-between">
                  <span>Espèces (Comptant) :</span>
                  <span className="font-bold">{formatPrice(selectedZStats ? selectedZStats.cashSalesOnly : selectedZSession.totalCashSales)}</span>
                </div>
                {selectedZStats && selectedZStats.creditDeposits > 0 && (
                  <div className="flex justify-between text-amber-700 font-medium">
                    <span>Acomptes Crédits (Espèces) :</span>
                    <span className="font-bold">+{formatPrice(selectedZStats.creditDeposits)}</span>
                  </div>
                )}
                {selectedZStats && selectedZStats.debtRecoveries > 0 && (
                  <div className="flex justify-between text-emerald-700 font-medium">
                    <span>Recouvrements Dettes :</span>
                    <span className="font-bold">+{formatPrice(selectedZStats.debtRecoveries)}</span>
                  </div>
                )}
                <div className="flex justify-between font-bold text-gray-900 pt-1 border-t border-gray-200">
                  <span>Total Espèces Tiroir :</span>
                  <span className="font-black">{formatPrice(selectedZSession.totalCashSales)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Mobile Money :</span>
                  <span className="font-bold">{formatPrice(selectedZSession.totalMobileMoneySales)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Carte Bancaire :</span>
                  <span className="font-bold">{formatPrice(selectedZSession.totalCardSales)}</span>
                </div>
                {selectedZStats && selectedZStats.creditTotal > 0 && (
                  <div className="flex justify-between text-purple-700 text-[10px]">
                    <span>Ventes à Crédit (Total) :</span>
                    <span className="font-semibold">{formatPrice(selectedZStats.creditTotal)}</span>
                  </div>
                )}
                <div className="pt-1.5 border-t border-gray-200 flex justify-between font-black text-sm">
                  <span>TOTAL VENTES :</span>
                  <span>{formatPrice(selectedZSession.totalSalesAmount)}</span>
                </div>
                {selectedZStats && (
                  <div className="flex justify-between text-[10px] text-gray-600">
                    <span>Total Réellement Encaissé :</span>
                    <span className="font-bold">{formatPrice(selectedZStats.totalCollected)}</span>
                  </div>
                )}
                {selectedZStats && selectedZStats.totalRefunds > 0 && (
                  <div className="flex justify-between text-[10px] text-rose-700 font-bold">
                    <span>Remboursements / Retours ({selectedZStats.returnsCount}) :</span>
                    <span>-{formatPrice(selectedZStats.totalRefunds)}</span>
                  </div>
                )}
              </div>

              {/* Rapprochement de caisse */}
              <div className="py-3 border-b border-dashed border-gray-400 space-y-1.5 text-[11px]">
                <p className="font-bold text-[10px] uppercase text-gray-500">Contrôle Espèces :</p>
                <div className="flex justify-between">
                  <span>Fond initial :</span>
                  <span>{formatPrice(selectedZSession.openingAmount)}</span>
                </div>
                <div className="flex justify-between">
                  <span>+ Total Espèces encaissées :</span>
                  <span>{formatPrice(selectedZSession.totalCashSales)}</span>
                </div>
                <div className="flex justify-between font-bold">
                  <span>= Espèces attendues :</span>
                  <span>{formatPrice(selectedZSession.expectedAmount || 0)}</span>
                </div>
                <div className="flex justify-between font-black text-sm pt-1 border-t border-gray-200">
                  <span>Espèces réelles :</span>
                  <span>{formatPrice(selectedZSession.closingAmount || 0)}</span>
                </div>
                <div className="flex justify-between font-black text-xs pt-1">
                  <span>ÉCART DE CAISSE :</span>
                  <span className={`${
                    (selectedZSession.difference || 0) === 0 ? "text-gray-900" : (selectedZSession.difference || 0) > 0 ? "text-green-700" : "text-red-700"
                  }`}>
                    {(selectedZSession.difference || 0) > 0 ? "+" : ""}{formatPrice(selectedZSession.difference || 0)}
                  </span>
                </div>
              </div>

              {/* Remarques */}
              {selectedZSession.notes && (
                <div className="py-2 border-b border-dashed border-gray-400 text-[10px] text-gray-600">
                  <p className="font-bold text-gray-700">Observations :</p>
                  <p className="italic">{selectedZSession.notes}</p>
                </div>
              )}

              {/* Signatures */}
              <div className="pt-6 pb-2 grid grid-cols-2 gap-4 text-[10px] text-center text-gray-600">
                <div>
                  <p className="border-t border-gray-400 pt-1 font-bold">Visa Caissier</p>
                </div>
                <div>
                  <p className="border-t border-gray-400 pt-1 font-bold">Visa Gérant</p>
                </div>
              </div>
            </div>

            {/* Boutons d'action */}
            <div className="p-4 border-t border-gray-100 bg-gray-50 flex gap-2 print:hidden">
              <button
                type="button"
                disabled={isDownloadingRapportZ}
                onClick={handleDownloadRapportZ}
                className="flex-1 py-2.5 rounded-xl border border-gray-300 text-xs font-bold text-gray-700 hover:bg-gray-100 flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isDownloadingRapportZ ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-gray-700" />
                    <span>Téléchargement...</span>
                  </>
                ) : (
                  <>
                    <Download className="h-3.5 w-3.5" />
                    <span>PDF</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handlePrint}
                className="flex-1 py-2.5 rounded-xl bg-primary text-white text-xs font-bold hover:opacity-90 flex items-center justify-center gap-1.5 transition-opacity shadow-md"
              >
                <Printer className="h-3.5 w-3.5" />
                Imprimer
              </button>
              <button
                type="button"
                onClick={() => setShowRapportZModal(false)}
                className="flex-1 py-2.5 rounded-xl bg-gray-800 text-white hover:bg-gray-900 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors shadow-sm"
              >
                <X className="h-3.5 w-3.5" />
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* MODAL 4 : RAPPORT X PROVISOIRE (POINT EN COURS DE JOURNÉE)    */}
      {/* ───────────────────────────────────────────────────────────── */}
      {showRapportXModal && activeCashSession && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-fade-in overflow-y-auto">
          <div className="bg-card border border-border/60 rounded-3xl p-6 w-full max-w-md shadow-2xl space-y-5 animate-scale-in my-8">
            <div className="flex items-center justify-between pb-3 border-b border-border/40">
              <div className="flex items-center gap-2.5">
                <div className="h-10 w-10 rounded-2xl bg-primary/10 text-primary flex items-center justify-center">
                  <FileText className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-foreground">Rapport X (Point d&apos;étape)</h3>
                  <p className="text-xs text-muted-foreground">Consultation provisoire sans fermeture de caisse</p>
                </div>
              </div>
              <button 
                onClick={() => setShowRapportXModal(false)}
                className="h-8 w-8 rounded-full hover:bg-secondary flex items-center justify-center text-muted-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-2xl bg-secondary/30 border border-border/40 p-4 space-y-3 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Caissier :</span>
                <span className="font-bold text-foreground">{activeCashSession.cashierName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Ouverture le :</span>
                <span className="font-medium text-foreground">
                  {new Date(activeCashSession.openedAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}
                </span>
              </div>
              <div className="pt-2 border-t border-border/40 flex justify-between">
                <span className="text-muted-foreground">Fond initial :</span>
                <span className="font-semibold text-foreground">{formatPrice(currentSessionStats.opening)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Ventes Espèces (Comptant) :</span>
                <span className="font-semibold text-foreground">{formatPrice(currentSessionStats.cashSalesOnly)}</span>
              </div>
              {currentSessionStats.creditDeposits > 0 && (
                <div className="flex justify-between text-amber-600 dark:text-amber-400 font-medium">
                  <span>Acomptes Crédits (Espèces) :</span>
                  <span className="font-bold">+{formatPrice(currentSessionStats.creditDeposits)}</span>
                </div>
              )}
              {currentSessionStats.debtRecoveries > 0 && (
                <div className="flex justify-between text-emerald-600 dark:text-emerald-400 font-medium">
                  <span>Recouvrements Dettes :</span>
                  <span className="font-bold">+{formatPrice(currentSessionStats.debtRecoveries)}</span>
                </div>
              )}
              <div className="flex justify-between font-semibold text-foreground pt-1 border-t border-border/20">
                <span>Total Espèces Tiroir :</span>
                <span className="font-bold text-primary">+{formatPrice(currentSessionStats.cash)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Ventes Mobile Money :</span>
                <span className="font-semibold text-foreground">{formatPrice(currentSessionStats.mm)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Ventes Carte :</span>
                <span className="font-semibold text-foreground">{formatPrice(currentSessionStats.card)}</span>
              </div>
              {currentSessionStats.creditTotal > 0 && (
                <div className="flex justify-between text-purple-600 dark:text-purple-400 text-xs">
                  <span>Ventes à Crédit (Total facturé) :</span>
                  <span className="font-semibold">{formatPrice(currentSessionStats.creditTotal)}</span>
                </div>
              )}
              {currentSessionStats.totalRefunds > 0 && (
                <div className="flex justify-between text-rose-600 dark:text-rose-400 text-xs font-bold">
                  <span>Remboursements effectués ({currentSessionStats.returnsCount}) :</span>
                  <span>-{formatPrice(currentSessionStats.totalRefunds)}</span>
                </div>
              )}
              <div className="pt-2 border-t border-border/40 flex justify-between font-bold text-sm">
                <span>Total Chiffre d'Affaires ({currentSessionStats.count} ventes) :</span>
                <span className="text-primary font-black">{formatPrice(currentSessionStats.total)}</span>
              </div>
              <div className="flex justify-between text-xs text-muted-foreground font-medium">
                <span>Total Réellement Encaissé :</span>
                <span className="font-bold text-foreground">{formatPrice(currentSessionStats.totalCollected)}</span>
              </div>
              <div className="p-3 bg-emerald-500/10 border border-emerald-500/20 rounded-xl flex justify-between items-center text-emerald-600 dark:text-emerald-400 font-bold">
                <span>Espèces théoriques dans le tiroir :</span>
                <span className="text-base">{formatPrice(currentSessionStats.expectedCashInDrawer)}</span>
              </div>
            </div>

            <div className="flex gap-3 pt-3 border-t border-border/40">
              <button
                type="button"
                onClick={() => setShowRapportXModal(false)}
                className="w-full py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-bold hover:opacity-90 transition-opacity"
              >
                Continuer le service
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* MODAL 5 : HISTORIQUE DES RAPPORTS Z                           */}
      {/* ───────────────────────────────────────────────────────────── */}
      {showHistoryModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-fade-in overflow-y-auto">
          <div className="bg-card border border-border/60 rounded-3xl p-6 w-full max-w-2xl shadow-2xl space-y-5 animate-scale-in my-8 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-border/40 shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="h-10 w-10 rounded-2xl bg-primary/10 text-primary flex items-center justify-center">
                  <History className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-foreground">Historique des Clôtures (Rapports Z)</h3>
                  <p className="text-xs text-muted-foreground">Consultez et réimprimez les shifts passés</p>
                </div>
              </div>
              <button 
                onClick={() => setShowHistoryModal(false)}
                className="h-8 w-8 rounded-full hover:bg-secondary flex items-center justify-center text-muted-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-3 pr-1">
              {cashSessions.filter(cs => cs.status === "closed").length === 0 ? (
                <div className="text-center py-12 text-muted-foreground text-xs">
                  <History className="h-8 w-8 mx-auto mb-2 opacity-30" />
                  Aucune clôture de caisse enregistrée pour le moment.
                </div>
              ) : (
                cashSessions
                  .filter(cs => cs.status === "closed")
                  .map((cs) => (
                    <div 
                      key={cs.id}
                      className="p-4 rounded-2xl border border-border/50 bg-secondary/20 hover:bg-secondary/40 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-foreground">{cs.cashierName || "Caissier"}</span>
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-secondary font-medium text-muted-foreground">
                            {cs.totalSalesCount} ventes
                          </span>
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          {new Date(cs.openedAt).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" })}
                          {" • "}
                          {new Date(cs.openedAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}
                          {" → "}
                          {cs.closedAt ? new Date(cs.closedAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : "N/A"}
                        </p>
                      </div>

                      <div className="flex items-center gap-4">
                        <div className="text-right">
                          <p className="font-bold text-foreground text-sm">{formatPrice(cs.totalSalesAmount)}</p>
                          <p className={`text-[10px] font-bold ${
                            (cs.difference || 0) === 0 ? "text-emerald-600" : (cs.difference || 0) > 0 ? "text-blue-600" : "text-destructive"
                          }`}>
                            Écart: {(cs.difference || 0) > 0 ? "+" : ""}{formatPrice(cs.difference || 0)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedZSession(cs);
                            setShowHistoryModal(false);
                            setShowRapportZModal(true);
                          }}
                          className="px-3 py-1.5 rounded-xl bg-primary/10 text-primary hover:bg-primary/20 font-bold transition-colors shrink-0"
                        >
                          Voir Z
                        </button>
                      </div>
                    </div>
                  ))
              )}
            </div>

            <div className="pt-3 border-t border-border/40 shrink-0">
              <button
                type="button"
                onClick={() => setShowHistoryModal(false)}
                className="w-full py-2.5 rounded-xl border border-border/60 text-sm font-medium hover:bg-secondary transition-colors"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}
      </div>
      {/* Modal de notification des dettes à échéance du jour pour le caissier */}
      {showDueDebtsModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-fade-in"
          onClick={() => setShowDueDebtsModal(false)}
        >
          <div
            className="bg-card border border-border/80 rounded-3xl p-6 w-full max-w-xl shadow-2xl space-y-4 animate-scale-in max-h-[90vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-border/40 shrink-0">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                  <Clock className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-foreground">Échéances de créances du jour</h3>
                  <p className="text-xs text-muted-foreground">
                    {todayDueDebts.length} client(s) ont un règlement prévu aujourd&apos;hui ou dépassé
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowDueDebtsModal(false)}
                className="h-8 w-8 rounded-full hover:bg-secondary flex items-center justify-center text-muted-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-2.5 pr-1">
              {todayDueDebts.map((debt) => {
                const remaining = debt.remainingAmount ?? (debt.total - (debt.amountPaid || 0));
                const todayStr = new Date().toISOString().split("T")[0];
                const dueStr = debt.dueDate ? debt.dueDate.split("T")[0] : "";
                const isOverdue = dueStr && dueStr < todayStr;
                const dueText = isOverdue
                  ? `Échue depuis le ${new Date(debt.dueDate!).toLocaleDateString("fr-FR")}`
                  : "Échéance aujourd'hui";

                return (
                  <div
                    key={debt.id}
                    className="p-3.5 rounded-2xl bg-secondary/30 border border-border/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-secondary/50 transition-colors"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-foreground text-sm">
                          {debt.customerName || "Client"}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                            isOverdue
                              ? "bg-rose-500/10 text-rose-500 border border-rose-500/20"
                              : "bg-amber-500/10 text-amber-500 border border-amber-500/20"
                          }`}
                        >
                          {dueText}
                        </span>
                      </div>

                      <div className="flex items-center gap-3 text-xs text-muted-foreground flex-wrap">
                        {debt.customerPhone ? (
                          <span className="flex items-center gap-1 font-medium text-foreground">
                            <Phone className="w-3 h-3 text-primary" /> {debt.customerPhone}
                          </span>
                        ) : (
                          <span className="italic text-muted-foreground/60">Numéro absent</span>
                        )}
                        <span>•</span>
                        <span>Réf: BTQ-{debt.id.slice(0, 8).toUpperCase()}</span>
                      </div>

                      <div className="text-xs">
                        <span className="text-muted-foreground">Reste à payer : </span>
                        <strong className="text-rose-500 font-black text-sm">
                          {formatPrice(remaining)}
                        </strong>
                        <span className="text-muted-foreground text-[11px]"> sur {formatPrice(debt.total)}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                      <button
                        type="button"
                        onClick={() => handleOpenWhatsAppReminder(debt)}
                        className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center gap-1.5 transition-all shadow-sm cursor-pointer"
                        title="Envoyer un rappel de paiement sur WhatsApp"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                        <span>Envoyer le rappel WhatsApp</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="pt-3 border-t border-border/40 flex justify-end shrink-0">
              <button
                type="button"
                onClick={() => setShowDueDebtsModal(false)}
                className="px-5 py-2 rounded-xl border border-border/60 text-xs font-semibold text-muted-foreground hover:bg-secondary transition-colors cursor-pointer"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal d'abonnement pour mise à niveau PRO */}
      <SubscriptionModal
        isOpen={subModalOpen}
        onClose={() => setSubModalOpen(false)}
        defaultPlan="PRO"
      />

      {/* Modal WhatsApp Saisie Rapide si numéro absent */}
      <WhatsAppModal
        isOpen={whatsappModalData.isOpen}
        onClose={() => setWhatsappModalData(prev => ({ ...prev, isOpen: false }))}
        title="Partager le ticket sur WhatsApp"
        defaultPhone={whatsappModalData.phone}
        customerName={whatsappModalData.customerName}
        messageText={whatsappModalData.messageText}
        onPhoneUpdated={handleWhatsAppPhoneUpdated}
      />

      {/* Centre de Synchronisation & Résolution de Conflits Offline-First */}
      <SyncCenterModal
        isOpen={showSyncCenter}
        onClose={() => setShowSyncCenter(false)}
      />

      {/* Modal Ventes & Retours rapides */}
      {showReturnsDrawerModal && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4 animate-fade-in">
          <div className="w-full sm:max-w-xl max-h-[88vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-card border border-border shadow-2xl p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div>
                <h3 className="text-base font-bold text-foreground">
                  Ventes récentes & Retours
                </h3>
                <p className="text-xs text-muted-foreground">
                  {role === "admin"
                    ? "Toutes les ventes récentes de la boutique"
                    : "Ventes de votre session de caisse en cours"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowReturnsDrawerModal(false)}
                className="p-2 rounded-xl hover:bg-secondary text-muted-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2 max-h-[60vh] overflow-y-auto pr-1">
              {(state.sales || [])
                .filter((s) => {
                  if (role === "admin") return true;
                  if (!activeCashSession) return false;
                  return s.sessionId === activeCashSession.id;
                })
                .slice(0, 20)
                .map((s) => {
                  const isBlocked = s.saleStatus === "cancelled" || s.saleStatus === "returned";
                  return (
                    <div
                      key={s.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-border bg-secondary/20 p-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-foreground truncate">
                            #{s.id.slice(0, 8)} • {s.customerName || "Client comptant"}
                          </span>
                          {s.saleStatus && s.saleStatus !== "completed" && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-600">
                              {s.saleStatus === "cancelled"
                                ? "Annulée"
                                : s.saleStatus === "returned"
                                ? "Retournée"
                                : "Retour partiel"}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          {new Date(s.createdAt).toLocaleString("fr-FR")} •{" "}
                          <span className="font-bold text-foreground">{formatPrice(s.total)}</span>
                          {(s.returnedAmount || 0) > 0 && (
                            <span className="text-rose-600 ml-1">
                              (-{formatPrice(s.returnedAmount || 0)})
                            </span>
                          )}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={isBlocked}
                        onClick={() => {
                          setShowReturnsDrawerModal(false);
                          setSelectedSaleForReturn(s);
                        }}
                        className="px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-40 text-white text-xs font-bold shrink-0 min-h-[40px]"
                      >
                        {isBlocked ? "Clôturée" : "Retour"}
                      </button>
                    </div>
                  );
                })}
            </div>
          </div>
        </div>
      )}

      {/* Modal Retour / Annulation */}
      <SaleReturnModal
        sale={selectedSaleForReturn}
        isOpen={Boolean(selectedSaleForReturn)}
        onClose={() => setSelectedSaleForReturn(null)}
      />
    </div>
  );
}
