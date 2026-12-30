import { AuthPage } from "@/ui/auth/AuthPage";

// Seen only where no product is set as the default: the middleware serves the product here otherwise.
export default function IndexPage() {
  return <AuthPage title="Naelao" lead="Open the address you were given to get to your Space." />;
}
