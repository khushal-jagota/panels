import one from "@story";
import extra from "./extra.css?raw";
import { assets } from "./own";
import { play } from "./player";

function address(index: number) {
  const pick = one.picks[index];
  if (pick && "opens" in pick) return "/#/" + pick.opens;
  return "/#/ask-the-boss?words=" + encodeURIComponent(pick?.says ?? one.own);
}

void play(
  document.body,
  one.pages,
  one.cast,
  assets,
  one.title,
  address,
  extra,
);
