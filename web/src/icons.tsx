// The app's icons: Jiggicons (paid set, added with `pnpm dlx jiggicons add <name> --variants outline,solid`
// into src/components/jiggicons). Outline by default, to match the thin-stroke look in design.md;
// they wiggle when you hover or focus the button or link they sit in. No sound.
// Brand logos (GitHub, Google) still come from react-icons.

import type { JiggiconComponent, JiggiconProps, JiggiconVariant } from 'jiggicons-react'
import { LuMaximize2, LuMinimize2 } from 'react-icons/lu'
import * as J from './components/jiggicons'

export type IconComponent = (props: JiggiconProps) => React.JSX.Element

function icon(Icon: JiggiconComponent, variant: JiggiconVariant = 'outline'): IconComponent {
  // Sized by CSS (size-4, the button's icon size…); 16px when nothing sets it.
  const Wrapped = ({ size = 16, ...props }: JiggiconProps) => <Icon variant={variant} size={size} {...props} />
  Wrapped.displayName = `Icon(${Icon.icon.name})`
  return Wrapped
}

export const IconAdd = icon(J.Add)
export const IconArchive = icon(J.Archive)
export const IconArrowRight = icon(J.ArrowRight)
export const IconArrowUp = icon(J.ArrowUp)
export const IconArrowUpRight = icon(J.ArrowUpRight)
export const IconBot = icon(J.Bot)
export const IconBranch = icon(J.Branch)
export const IconBug = icon(J.Bug)
export const IconChat = icon(J.ChatEmpty)
export const IconSupport = icon(J.Headset)
export const IconCheck = icon(J.Checkmark)
export const IconCrown = icon(J.Crown, 'solid')
export const IconPlan = icon(J.Crown)
export const IconCheckCircle = icon(J.CheckmarkCircle)
export const IconChevronDown = icon(J.ChevronDown)
export const IconChevronRight = icon(J.ChevronRight)
export const IconChevronUp = icon(J.ChevronUp)
export const IconChevronUpDown = icon(J.ChevronUpDown)
export const IconClick = icon(J.CursorClick)
export const IconClose = icon(J.Dismiss)
export const IconCode = icon(J.Code)
export const IconCompose = icon(J.Compose)
export const IconConsole = icon(J.WindowConsole)
export const IconCopy = icon(J.Copy)
export const IconBox = icon(J.Box)
export const IconCube = icon(J.Cube)
export const IconLayers = icon(J.Layer)
export const IconEdit = icon(J.Edit)
export const IconGauge = icon(J.Gauge)
export const IconDelete = icon(J.Delete)
export const IconDesktop = icon(J.Desktop)
export const IconDownload = icon(J.Download)
export const IconError = icon(J.ErrorCircle)
export const IconStop = icon(J.Stop, 'solid')
export const IconEye = icon(J.Eye)
export const IconEyeOff = icon(J.EyeOff)
export const IconFile = icon(J.Document)
export const IconFileEdit = icon(J.DocumentEdit)
export const IconFileSearch = icon(J.DocumentSearch)
export const IconFileText = icon(J.DocumentText)
export const IconFolder = icon(J.Folder)
export const IconFolderOpen = icon(J.FolderOpen)
export const IconFullScreen = icon(J.FullScreenMaximize)
// Two arrows apart and together: not in the set, so Lucide's, as thin as the rest.
export const IconExpand = ({ className }: { className?: string }) => <LuMaximize2 strokeWidth={1.5} aria-hidden className={className} />
export const IconContract = ({ className }: { className?: string }) => <LuMinimize2 strokeWidth={1.5} aria-hidden className={className} />
export const IconGlobe = icon(J.Globe)
export const IconImage = icon(J.Image)
export const IconInfo = icon(J.Info)
export const IconKey = icon(J.Key)
export const IconLink = icon(J.Link)
export const IconLock = icon(J.Lock)
export const IconMail = icon(J.Mail)
export const IconMenu = icon(J.Navigation)
export const IconMinus = icon(J.Subtract)
export const IconMoon = icon(J.WeatherMoon)
export const IconMore = icon(J.More)
export const IconOpen = icon(J.Open)
export const IconOffline = icon(J.WifiOff)
export const IconPanelLeftClose = icon(J.PanelLeftContract)
export const IconPanelLeftOpen = icon(J.PanelLeftExpand)
export const IconPanelRightClose = icon(J.PanelRightContract)
export const IconPanelRightOpen = icon(J.PanelRightExpand)
export const IconPaste = icon(J.ClipboardPaste)
export const IconPhone = icon(J.Phone)
export const IconPin = icon(J.Pin)
export const IconPower = icon(J.Power)
export const IconPlay = icon(J.Play)
export const IconRename = icon(J.Rename)
export const IconUnpin = icon(J.PinOff)
export const IconUpload = icon(J.Upload)
export const IconPlug = icon(J.PlugConnected)
export const IconPullRequest = icon(J.BranchRequest)
export const IconReload = icon(J.ArrowClockwise)
export const IconRotate = icon(J.RotateLeft)
export const IconSave = icon(J.Save)
export const IconSearch = icon(J.Search)
export const IconSettings = icon(J.Settings)
export const IconSignOut = icon(J.SignOut)
export const IconSun = icon(J.WeatherSunny)
export const IconSync = icon(J.ArrowSync)
export const IconTaskList = icon(J.TaskList)
export const IconTerminal = icon(J.Terminal)
export const IconUnarchive = icon(J.ArchiveArrowBack)
export const IconUnlink = icon(J.LinkDismiss)
export const IconVideo = icon(J.Video)
export const IconWrench = icon(J.Wrench)
