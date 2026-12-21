import { NotFoundView } from "@/components/not-found-view";

// 订座区的 404（比如写错或过期的 /book/r/<编号>、停业门店）：保留订座页的页头。
export default function BookNotFound() {
  return <NotFoundView variant="guest" />;
}
