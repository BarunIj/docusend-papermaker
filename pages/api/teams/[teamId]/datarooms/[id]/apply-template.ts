import applyTemplate from "@/ee/features/templates/api/datarooms/apply-template";

import { withTieredRoom } from "@/lib/api/auth/with-session-team";

export default withTieredRoom(applyTemplate);
