import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, NavLink, Route, Routes } from "react-router";
import { AuthPullRoute } from "./routes/AuthPullRoute";
import { BalancesRoute } from "./routes/BalancesRoute";
import { HistoryRoute } from "./routes/HistoryRoute";
import { HomeRoute } from "./routes/home/HomeRoute";
import { SendRoute } from "./routes/SendRoute";
import { WalletRoute } from "./routes/WalletRoute";
import { WithdrawRoute } from "./routes/WithdrawRoute";
import { PrivyAuthBoundary } from "./sdk/PrivyAuthSample";
import { useSession } from "./sdk/RainSession";
import { SampleEnvironment } from "./sdk/SampleEnvironment";
import { styles } from "./ui/components";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

const NAV = [
  { to: "/", label: "Home" },
  { to: "/wallet", label: "Wallet" },
  { to: "/balances", label: "Balances" },
  { to: "/send", label: "Send" },
  { to: "/withdraw", label: "Withdraw" },
  { to: "/auth-pull", label: "Auth Pull" },
  { to: "/history", label: "History" },
] as const;

function App() {
  const { chain } = useSession();
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1>Rain SDK</h1>
        <span className={styles.muted}>
          {SampleEnvironment.displayName} · {chain.displayName}
        </span>
      </header>
      <nav className={styles.nav}>
        {NAV.map((item) => (
          <NavLink key={item.to} to={item.to} end>
            {item.label}
          </NavLink>
        ))}
      </nav>
      <Routes>
        <Route path="/" element={<HomeRoute />} />
        <Route path="/wallet" element={<WalletRoute />} />
        <Route path="/balances" element={<BalancesRoute />} />
        <Route path="/send" element={<SendRoute />} />
        <Route path="/withdraw" element={<WithdrawRoute />} />
        <Route path="/auth-pull" element={<AuthPullRoute />} />
        <Route path="/history" element={<HistoryRoute />} />
      </Routes>
    </div>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <PrivyAuthBoundary>
          <App />
        </PrivyAuthBoundary>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
