import { cafeConfig, hasStaffModules } from '@tampiloka/cafe-core/src/config/cafe';
import menuData from '../content/menu.json';
import { CafeLandingPage, type FeaturedMenuItem } from '../components/landing-page';

export default function HomePage() {
  const categoryNames = new Map(menuData.categories.map((cat) => [cat.id, cat.name]));
  const availableItems = menuData.items.filter((item) => item.active && item.available);

  const featuredItems: FeaturedMenuItem[] = availableItems.slice(0, 6).map((item) => {
    const defaultVariant = item.variants.find((variant) => variant.isDefault) ?? item.variants[0];
    return {
      id: item.id,
      name: item.name,
      description: item.description,
      categoryName: categoryNames.get(item.categoryId) ?? '',
      photo: item.photos[0] ?? null,
      priceIdr: defaultVariant?.priceIdr ?? 0,
    };
  });

  return (
    <CafeLandingPage
      brand={{
        name: cafeConfig.brand.name,
        shortName: cafeConfig.brand.shortName,
        description: cafeConfig.brand.description,
      }}
      venue={{
        tenantSlug: cafeConfig.venue.tenantSlug,
        outletSlug: cafeConfig.venue.outletSlug,
        name: cafeConfig.venue.name,
        address: cafeConfig.venue.address,
        phone: cafeConfig.venue.phone,
      }}
      info={{
        openHoursText: menuData.info.openHoursText,
        facilitiesText: menuData.info.facilitiesText,
        availabilityNote: menuData.info.availabilityNote,
      }}
      featuredItems={featuredItems}
      totalMenuCount={availableItems.length}
      hasStaffPortal={hasStaffModules()}
    />
  );
}
