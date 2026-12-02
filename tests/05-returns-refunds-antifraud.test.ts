import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  createCleanEmptyState,
  getSessionStats,
  storeReducer,
  type CashSession,
  type Product,
  type ProductBatch,
  type Sale,
  type SaleReturn,
  type StoreState,
} from "@/context/StoreContext";
import {
  enqueueOutboxOperation,
  getOutboxItems,
  makeScopeKey,
} from "@/lib/offlineDb";
import { installTestHarness } from "./helpers/mockBrowserEnv";

describe("Lot 5 — Scénario 13 : Retours, Annulations 3 états, Caisse X/Z & Anti-Fraude", () => {
  beforeEach(() => {
    installTestHarness();
  });

  it("Met à jour le stock vendable (intact), le stock défectueux (damaged) et la perte (unrecoverable) + CA net et tiroir-caisse", () => {
    const baseState: StoreState = createCleanEmptyState();
    const productA: Product = {
      id: "prod-a",
      name: "Savon",
      sku: "SAV-1",
      category: "Hygiène",
      price: 1000,
      cost: 600,
      stock: 10,
      defectiveStock: 0,
      minStock: 2,
      image: "🧼",
      createdAt: "2026-12-01T08:00:00.000Z",
    };
    const productB: Product = {
      id: "prod-b",
      name: "Huile",
      sku: "HUI-1",
      category: "Alimentation",
      price: 2500,
      cost: 1800,
      stock: 5,
      defectiveStock: 0,
      minStock: 1,
      image: "🧴",
      createdAt: "2026-12-01T08:00:00.000Z",
    };
    const batchA: ProductBatch = {
      id: "batch-a1",
      storeId: "store-1",
      productId: "prod-a",
      batchNumber: "LOT-001",
      expiryDate: "2027-06-01",
      initialQuantity: 10,
      currentQuantity: 10,
      createdAt: "2026-12-01T08:00:00.000Z",
    };
    const session: CashSession = {
      id: "sess-1",
      storeId: "store-1",
      userId: "user-1",
      cashierName: "Aïcha",
      openingAmount: 5000,
      totalCashSales: 0,
      totalMobileMoneySales: 0,
      totalCardSales: 0,
      totalSalesCount: 0,
      totalSalesAmount: 0,
      openedAt: "2026-12-01T08:00:00.000Z",
      status: "open",
    };
    const sale: Sale = {
      id: "sale-1",
      items: [
        {
          id: "si-1",
          productId: "prod-a",
          productName: "Savon",
          quantity: 3,
          unitPrice: 1000,
          total: 3000,
          unitMultiplier: 1,
          batchId: "batch-a1",
        },
        {
          id: "si-2",
          productId: "prod-b",
          productName: "Huile",
          quantity: 2,
          unitPrice: 2500,
          total: 5000,
          unitMultiplier: 1,
        },
      ],
      subtotal: 8000,
      tax: 0,
      discount: 0,
      total: 8000,
      paymentMethod: "cash",
      createdAt: "2026-12-01T09:00:00.000Z",
      sessionId: "sess-1",
      saleStatus: "completed",
      returnedAmount: 0,
    };

    // 1. Appliquer la vente initiale
    const afterSale = storeReducer(
      {
        ...baseState,
        products: [productA, productB],
        batches: [batchA],
        cashSessions: [session],
        activeCashSession: session,
      },
      { type: "COMPLETE_SALE", payload: sale }
    );

    assert.equal(afterSale.products.find((p) => p.id === "prod-a")?.stock, 7);
    assert.equal(afterSale.batches.find((b) => b.id === "batch-a1")?.currentQuantity, 7);
    assert.equal(afterSale.products.find((p) => p.id === "prod-b")?.stock, 3);

    // 2. Retour partiel : 2 Savons intacts (remis en stock + lot), 1 Huile endommagée (defectiveStock)
    const partialReturn: SaleReturn = {
      id: "ret-1",
      storeId: "store-1",
      saleId: "sale-1",
      returnType: "partial_return",
      totalReturnAmount: 4500,
      reason: "Client a retourné 2 savons intacts et 1 bouteille fissurée",
      refundMode: "immediate",
      refundMethod: "cash",
      refundStatus: "completed",
      amountRefunded: 4500,
      sessionId: "sess-1",
      createdBy: "user-1",
      cashierName: "Aïcha",
      managerApproved: true,
      createdAt: "2026-12-01T10:00:00.000Z",
      items: [
        {
          id: "sri-1",
          returnId: "ret-1",
          saleItemId: "si-1",
          productId: "prod-a",
          productName: "Savon",
          quantity: 2,
          unitMultiplier: 1,
          quantityReference: 2,
          unitPrice: 1000,
          totalRefund: 2000,
          condition: "intact",
          batchId: "batch-a1",
        },
        {
          id: "sri-2",
          returnId: "ret-1",
          saleItemId: "si-2",
          productId: "prod-b",
          productName: "Huile",
          quantity: 1,
          unitMultiplier: 1,
          quantityReference: 1,
          unitPrice: 2500,
          totalRefund: 2500,
          condition: "damaged",
        },
      ],
    };

    const afterReturn = storeReducer(afterSale, {
      type: "PROCESS_SALE_RETURN",
      payload: partialReturn,
    });

    // Vérification stocks 3 états
    const prodAAfter = afterReturn.products.find((p) => p.id === "prod-a");
    const prodBAfter = afterReturn.products.find((p) => p.id === "prod-b");
    assert.equal(prodAAfter?.stock, 9);
    assert.equal(afterReturn.batches.find((b) => b.id === "batch-a1")?.currentQuantity, 9);
    assert.equal(prodBAfter?.stock, 3); // Pas remis en stock vendable
    assert.equal(prodBAfter?.defectiveStock, 1); // Transféré vers stock défectueux

    // Vérification statut de la vente (immuable, pas supprimée)
    const updatedSale = afterReturn.sales.find((s) => s.id === "sale-1");
    assert.equal(updatedSale?.saleStatus, "partially_returned");
    assert.equal(updatedSale?.returnedAmount, 4500);

    // Vérification Caisse X/Z : 5000 ouverture + 8000 vente espèces - 4500 remboursement espèces = 8500
    const stats = getSessionStats(
      afterReturn.activeCashSession,
      afterReturn.sales,
      afterReturn.cashSessions,
      afterReturn.saleReturns || [],
      afterReturn.saleRefundPayouts || []
    );
    assert.equal(stats.cashRefunds, 4500);
    assert.equal(stats.expectedCashInDrawer, 8500);

    // Vérification idempotence reducer (double dispatch ignoré)
    const afterDuplicate = storeReducer(afterReturn, {
      type: "PROCESS_SALE_RETURN",
      payload: partialReturn,
    });
    assert.equal(afterDuplicate.saleReturns?.length, 1);
    assert.equal(afterDuplicate.products.find((p) => p.id === "prod-a")?.stock, 9);
  });

  it("Enregistre un remboursement différé puis le règle en espèces avec déduction exacte de caisse", async () => {
    const baseState = createCleanEmptyState();
    const session: CashSession = {
      id: "sess-2",
      storeId: "store-1",
      userId: "user-1",
      openingAmount: 10000,
      totalCashSales: 0,
      totalMobileMoneySales: 0,
      totalCardSales: 0,
      totalSalesCount: 0,
      totalSalesAmount: 0,
      openedAt: "2026-12-01T08:00:00.000Z",
      status: "open",
    };
    const sale: Sale = {
      id: "sale-2",
      items: [
        {
          id: "si-20",
          productId: "prod-x",
          productName: "Riz 25kg",
          quantity: 1,
          unitPrice: 15000,
          total: 15000,
        },
      ],
      subtotal: 15000,
      tax: 0,
      discount: 0,
      total: 15000,
      paymentMethod: "cash",
      createdAt: "2026-12-01T09:00:00.000Z",
      sessionId: "sess-2",
    };

    const s1 = storeReducer(
      { ...baseState, cashSessions: [session], activeCashSession: session },
      { type: "COMPLETE_SALE", payload: sale }
    );

    const deferredReturn: SaleReturn = {
      id: "ret-diff-1",
      storeId: "store-1",
      saleId: "sale-2",
      returnType: "full_cancel",
      totalReturnAmount: 15000,
      reason: "Sac percé non récupérable, remboursement différé",
      refundMode: "deferred",
      refundMethod: null,
      refundStatus: "pending",
      amountRefunded: 0,
      sessionId: "sess-2",
      managerApproved: true,
      createdAt: "2026-12-01T10:00:00.000Z",
      items: [
        {
          id: "sri-20",
          returnId: "ret-diff-1",
          saleItemId: "si-20",
          productId: "prod-x",
          productName: "Riz 25kg",
          quantity: 1,
          quantityReference: 1,
          unitPrice: 15000,
          totalRefund: 15000,
          condition: "unrecoverable",
        },
      ],
    };

    const s2 = storeReducer(s1, {
      type: "PROCESS_SALE_RETURN",
      payload: deferredReturn,
    });

    // Tant que différé et non payé, le tiroir-caisse n'a pas encore sorti les 15 000
    const statsPending = getSessionStats(
      s2.activeCashSession,
      s2.sales,
      s2.cashSessions,
      s2.saleReturns || [],
      s2.saleRefundPayouts || []
    );
    assert.equal(statsPending.cashRefunds, 0);
    assert.equal(statsPending.expectedCashInDrawer, 25000);

    // Règlement du remboursement différé
    const s3 = storeReducer(s2, {
      type: "SETTLE_DEFERRED_REFUND",
      payload: {
        payout: {
          id: "payout-1",
          storeId: "store-1",
          returnId: "ret-diff-1",
          amount: 15000,
          paymentMethod: "cash",
          sessionId: "sess-2",
          paidAt: "2026-12-01T12:00:00.000Z",
        },
        newAmountRefunded: 15000,
        newStatus: "completed",
      },
    });

    const statsSettled = getSessionStats(
      s3.activeCashSession,
      s3.sales,
      s3.cashSessions,
      s3.saleReturns || [],
      s3.saleRefundPayouts || []
    );
    assert.equal(statsSettled.cashRefunds, 15000);
    assert.equal(statsSettled.expectedCashInDrawer, 10000);

    // Vérification mise en file Outbox hors-ligne
    await enqueueOutboxOperation({
      id: "ret:ret-diff-1",
      idempotencyKey: "ret-diff-1",
      userId: "user-1",
      storeId: "store-1",
      opType: "PROCESS_SALE_RETURN",
      entityType: "sale_return",
      entityId: "ret-diff-1",
      payload: deferredReturn,
      createdAt: "2026-12-01T10:00:00.000Z",
    });
    const outbox = await getOutboxItems({ scopeKey: makeScopeKey("user-1", "store-1") });
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].opType, "PROCESS_SALE_RETURN");
  });
});

