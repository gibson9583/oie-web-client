/** One Tab stop for a vertical list of native actions. The button itself is
 * the identity, so filtering/reordering keyed children keeps the active item.
 * Rebind on a React commit that changes the members. */
export declare function actionList(list: HTMLElement): () => void;
