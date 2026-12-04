import type { KrogerStore } from "@todo-app/shared/kroger";

type Props = {
  store: KrogerStore;
  /** `span` inside a list item's text, `p` on its own. */
  as?: "p" | "span";
  /** Ids for the name and the address, for a control to be named or described by them. */
  nameId?: string;
  addressId?: string;
};

/**
 * A Kroger store's name and address, every field as Kroger returns it and in
 * full: long ones wrap, never truncate (the Acceptable Use Policy; see
 * @todo-app/shared/kroger). The fields are only laid out, never reworded.
 */
export function StoreAddress({ store, as: Tag = "p", nameId, addressId }: Props) {
  const { addressLine1, city, state, zipCode } = store.address;
  return (
    <>
      <Tag id={nameId} className="store-name">
        {store.name}
      </Tag>
      <Tag id={addressId} className="store-address">
        {addressLine1}
        <br />
        {city}, {state} {zipCode}
      </Tag>
    </>
  );
}

/** Our own note beside Kroger's record, for a store that lists no pickup (Phase 7's cart is pickup only). */
export const NO_PICKUP_NOTE = "No pickup at this store";
