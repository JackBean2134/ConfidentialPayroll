import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "ConfidentialPayroll — Confidential Payroll on BNB Chain (Zama FHEVM)",
  description:
    "Fully homomorphic encryption (FHE) payroll on BNB Chain testnet: salaries, pool and balances stay encrypted on-chain; only authorized parties can decrypt, with snapshot-based selective disclosure to auditors.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
