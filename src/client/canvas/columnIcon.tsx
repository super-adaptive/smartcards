import {
  Banknote,
  BookOpen,
  Briefcase,
  Building,
  Building2,
  Calendar,
  Camera,
  ChartBar,
  ChartLine,
  ChartPie,
  CircleCheck,
  Clock,
  Cloud,
  Code,
  Compass,
  Cpu,
  CreditCard,
  Database,
  Factory,
  Flag,
  FlaskConical,
  Gavel,
  Globe,
  GraduationCap,
  Hammer,
  Headphones,
  Heart,
  Hourglass,
  Layers,
  Leaf,
  Lightbulb,
  Lock,
  type LucideIcon,
  Mail,
  Map as MapIcon,
  Megaphone,
  MessageSquare,
  Microscope,
  Monitor,
  Network,
  Package,
  Palette,
  PenTool,
  Phone,
  Puzzle,
  Rocket,
  Scale,
  Server,
  Settings,
  Shield,
  ShoppingCart,
  Smartphone,
  Sparkles,
  Star,
  Target,
  Truck,
  User,
  Users,
  UsersRound,
  Wrench,
  Zap,
} from 'lucide-react';
import { DynamicIcon, type IconName } from 'lucide-react/dynamic';
import type { ReactElement } from 'react';
import { isPackIcon, type Look, lucideFileName } from '../../shared/columns';

/** The common icons (`COMMON_COLUMN_ICONS`) by their stored names, imported one by one so they draw without loading. */
export const COLUMN_ICON_COMPONENTS: Record<string, LucideIcon> = {
  Users,
  User,
  UsersRound,
  Building,
  Building2,
  Briefcase,
  Code,
  Server,
  Database,
  Cloud,
  Shield,
  Lock,
  Smartphone,
  Monitor,
  Globe,
  Network,
  Cpu,
  Wrench,
  Hammer,
  Settings,
  Rocket,
  Flag,
  Target,
  Lightbulb,
  FlaskConical,
  Microscope,
  BookOpen,
  GraduationCap,
  Megaphone,
  MessageSquare,
  Mail,
  Phone,
  Headphones,
  ShoppingCart,
  CreditCard,
  Banknote,
  ChartBar,
  ChartLine,
  ChartPie,
  Truck,
  Package,
  Factory,
  Leaf,
  Heart,
  Scale,
  Gavel,
  Palette,
  PenTool,
  Camera,
  Calendar,
  Clock,
  Map: MapIcon,
  Compass,
  Layers,
  Puzzle,
  Star,
  Zap,
  Sparkles,
  CircleCheck,
  Hourglass,
};

const placeholders = new Map<number, () => ReactElement>();

/** An empty box the size of an icon, one component per size so it stays mounted while the icon loads. */
function placeholderOf(size: number) {
  let p = placeholders.get(size);
  if (!p) {
    p = () => <span className="column-icon" style={{ display: 'inline-block', width: size, height: size }} />;
    placeholders.set(size, p);
  }
  return p;
}

/** A column's or an area's logo or icon at `size` px, or nothing. */
export function LookBadge({ look, size = 20 }: { look: Look; size?: number }) {
  if (look.image) {
    return <img className="column-logo" src={look.image} alt="" width={size} height={size} />;
  }
  if (!look.icon) return null;
  if (isPackIcon(look.icon)) {
    // The server's SVG as a mask over the text colour, so a pack icon takes the colour a Lucide one would.
    const [pack, name] = look.icon.split(':');
    const mask = `url(/api/icons/${pack}/${name}.svg)`;
    return (
      <span
        className="column-icon pack-icon"
        aria-hidden="true"
        data-icon={look.icon}
        style={{ width: size, height: size, maskImage: mask, WebkitMaskImage: mask }}
      />
    );
  }
  const Icon = COLUMN_ICON_COMPONENTS[look.icon];
  if (Icon) return <Icon className="column-icon" size={size} aria-hidden="true" data-icon={look.icon} />;
  // Any other Lucide icon loads on first use; an empty box of the same size holds its place until then.
  const file = lucideFileName(look.icon);
  if (!file) return null;
  return (
    <DynamicIcon
      name={file as IconName}
      className="column-icon"
      size={size}
      aria-hidden="true"
      data-icon={look.icon}
      fallback={placeholderOf(size)}
    />
  );
}
