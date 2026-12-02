// Static-snapshot entry: renders the same RadarPage the Next.js app serves, reading
// pre-exported JSON beside the page (see lib/snapshot.ts and build.sh).
import { createRoot } from "react-dom/client";

import RadarPage from "../app/page";

const el = document.getElementById("root");
if (el) createRoot(el).render(<RadarPage />);
