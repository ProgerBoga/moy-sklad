import Image from "next/image";
import rack from "./rack.webp";

export function Brand() {
  return <div className="brand">
    <Image width={34} height={36} src="/mark.svg" alt="" loading="eager"/>
    <span>Мой склад</span>
  </div>;
}

export function WarehouseArt() {
  return <div className="warehouse-scene" aria-hidden="true">
    <Image src={rack} alt="" draggable={false} loading="eager" className="warehouse-art"/>
  </div>;
}
