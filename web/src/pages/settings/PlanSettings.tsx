import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { SelfHostPlan, SELF_HOST_PERKS } from '@/components/billing/PlanDialog'
import StudentPlan, { shortDate } from '@/components/billing/StudentPlan'
import { rowsClass, SettingRow, SettingsFrame, SettingsSection } from '@/components/settings/SettingsFrame'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/Card'
import { Loading } from '@/components/ui/Spinner'
import { IconCheck } from '@/icons'
import { useBilling, useCheckout, usePortal } from '@/hooks/useBilling'
import { useStudent } from '@/hooks/useStudent'
import { apiErrorMessage } from '@/lib/apiError'
import { BUYING, isBuyLink } from '@/lib/buyLink'
import PhoneText from '@/components/ui/PhoneText'
import { toast } from '@/lib/toast'

/** Perks of paying for it, not of a student's free year. */
const BOUGHT_PERKS = new Set(['Pay once', 'Free lifetime updates'])

/** The user's plan: Self-host, bought once (through Tiun or Polar, by country) or free for a year at a time as a student. */
export default function PlanSettings() {
  const billing = useBilling()
  const portal = usePortal()
  // Asked for along with the plan, not after it, so the student section comes sooner.
  useStudent()
  const data = billing.data
  const studentUntil = data?.studentUntil

  // From the website's "Buy lifetime": opens checkout once the plan is known.
  const checkout = useCheckout()
  const location = useLocation()
  const navigate = useNavigate()
  const buy = isBuyLink(location)
  const ready = !!data
  const canBuy = !!data?.enabled && !data.licensed
  useEffect(() => {
    if (!buy || !ready) return
    navigate('/settings/plan', { replace: true, state: BUYING })
    if (canBuy) {
      checkout.mutate(undefined, {
        onError: (error) => toast.error("Couldn't open checkout", { description: apiErrorMessage(error) }),
      })
    }
    // checkout.mutate is stable; this runs once, when the plan arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buy, ready, canBuy, navigate])

  return (
    <SettingsFrame
      title="Plan"
      description={<PhoneText phone="Lunal runs on your own keys.">Lunal runs on your own agent subscriptions and sandbox keys.</PhoneText>}
    >
      {billing.isLoading ? (
        <Loading />
      ) : billing.isError || !data ? (
        <EmptyState title="Couldn't load your plan" description="Refresh the page to try again." />
      ) : !data.enabled ? (
        <SettingsSection>
          <div className={rowsClass}>
            <SettingRow title="Self-host" description="Payments aren't set up on this server, so everything is free.">
              <Badge tone="success">Active</Badge>
            </SettingRow>
          </div>
        </SettingsSection>
      ) : data.licensed ? (
        <SettingsSection>
          <div className={rowsClass}>
            <SettingRow
              title="Self-host"
              description={
                studentUntil
                  ? `Free for students, until ${shortDate(studentUntil)}.`
                  : data.licensedAt
                    ? `Yours since ${shortDate(data.licensedAt)}. Paid once.`
                    : 'Paid once.'
              }
            >
              {studentUntil && <Badge tone="info">Student</Badge>}
              <Badge tone="success">Active</Badge>
            </SettingRow>
            <div className="py-4">
              <ul className="space-y-2">
                {SELF_HOST_PERKS.filter((perk) => !studentUntil || !BOUGHT_PERKS.has(perk)).map((perk) => (
                  <li key={perk} className="flex gap-2 text-[13px] leading-5 text-fg-muted">
                    <IconCheck className="mt-0.5 size-4 shrink-0 text-success" />
                    {perk}
                  </li>
                ))}
              </ul>
            </div>
            {!studentUntil && (
              <SettingRow title="Receipts" description={`Your order and invoice, on ${data.paidWith === 'tiun' ? 'Tiun' : 'Polar'}.`}>
                <Button
                  size="sm"
                  loading={portal.isPending}
                  onClick={() =>
                    portal.mutate(undefined, {
                      onError: (error) => toast.error("Couldn't open receipts", { description: apiErrorMessage(error) }),
                    })
                  }
                >
                  Open
                </Button>
              </SettingRow>
            )}
          </div>
        </SettingsSection>
      ) : (
        <>
          <SettingsSection
            title="No plan yet"
            description={
              <PhoneText phone="Set up for free. Starting tasks needs a plan.">
                Set everything up for free. Starting tasks needs the Self-host plan.
              </PhoneText>
            }
          >
            <SelfHostPlan wide />
          </SettingsSection>
          <StudentPlan skeleton />
        </>
      )}
      {/* A free year about to end can be renewed. */}
      {data?.enabled && data.licensed && <StudentPlan />}
    </SettingsFrame>
  )
}
