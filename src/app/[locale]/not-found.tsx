import { NotFoundView } from "@/components/not-found-view";

// 兜底 404（地址乱写、没有专属 404 的区域）：食客口吻，指回订座。订座区和后台各有自己的 not-found.tsx。
export default function NotFound() {
  return (
    <main className="flex flex-1 flex-col justify-center bg-background">
      <NotFoundView variant="guest" />
    </main>
  );
}
