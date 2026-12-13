import { Suspense } from "react";
import { onBoardUser } from "@/features/auth/actions/index";

async function UserOnboarder() {
  await onBoardUser();
  return null;
}

export default function RootGroupLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <>
      <Suspense fallback={null}>
        <UserOnboarder />
      </Suspense>
      {children}
    </>
  );
}
