import logo from "../assets/chexter-logo.png";

type BrandLogoProps = {
  className?: string;
};

/**
 * The Chexter logo: the mascot over the name. Its alt text is the name, so it
 * reads as "Chexter" wherever it stands in for the word. The width and height
 * are the file's own (pwa/generate-logos.ts prints them), so the browser
 * reserves the right shape before it loads; CSS sets the size shown.
 */
export function BrandLogo({ className }: BrandLogoProps) {
  return <img className={className} src={logo} width={336} height={252} alt="Chexter" />;
}
