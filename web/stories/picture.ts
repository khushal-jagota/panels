import one from "@story";
import { assets } from "./own";
import { card_picture } from "./card";

Object.assign(window, {
  picture: card_picture(one, assets).then((canvas) =>
    canvas.toDataURL("image/webp", 0.92),
  ),
});
