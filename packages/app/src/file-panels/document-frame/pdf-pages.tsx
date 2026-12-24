import { useCallback, useEffect, useMemo, useState } from "react";
import { FlatList, Image, PixelRatio, Text, View, type LayoutChangeEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import { FLOATING_ACTION_BUTTON_CLEARANCE } from "@/components/ui/floating-action-button";
import { paseoFiles, type PdfPageSize } from "../../../modules/paseo-files";
import { FilePanelLoading } from "../loading";

const PAGE_GAP = 8;

type PdfState =
  | { status: "loading" }
  | { status: "ready"; pages: PdfPageSize[] }
  | { status: "error"; message: string };

/** Android has no inline PDF viewer: pages are rendered to images by `PdfRenderer` on demand. */
export function PdfPages({ url, testID }: { url: string; testID?: string }) {
  const [state, setState] = useState<PdfState>({ status: "loading" });
  const [width, setWidth] = useState(0);

  useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    paseoFiles
      ?.readPdfPages(url)
      .then((pages) => active && setState({ status: "ready", pages }))
      .catch((error: unknown) => {
        if (active) setState({ status: "error", message: errorMessage(error) });
      });
    return () => {
      active = false;
    };
  }, [url]);

  const { bottom } = useSafeAreaInsets();
  // Room under the last page for the file tab's floating Download button.
  const listStyle = useMemo(
    () => [styles.list, { paddingBottom: FLOATING_ACTION_BUTTON_CLEARANCE + bottom }],
    [bottom],
  );

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    setWidth(Math.round(event.nativeEvent.layout.width));
  }, []);

  const renderItem = useCallback(
    ({ item, index }: { item: PdfPageSize; index: number }) => (
      <PdfPage url={url} index={index} size={item} width={width} />
    ),
    [url, width],
  );

  let body;
  if (state.status === "loading" || width === 0) body = <FilePanelLoading />;
  else if (state.status === "error") body = <Text style={styles.errorText}>{state.message}</Text>;
  else {
    body = (
      <FlatList
        data={state.pages}
        renderItem={renderItem}
        keyExtractor={pageKey}
        contentContainerStyle={listStyle}
        initialNumToRender={2}
        maxToRenderPerBatch={2}
        windowSize={3}
        removeClippedSubviews
      />
    );
  }
  return (
    <View style={styles.container} onLayout={handleLayout} testID={testID}>
      {body}
    </View>
  );
}

function PdfPage(props: { url: string; index: number; size: PdfPageSize; width: number }) {
  const { url, index, size, width } = props;
  const [page, setPage] = useState<{ source: { uri: string } } | { error: string } | null>(null);
  const height = size.width > 0 ? Math.round((width * size.height) / size.width) : width;
  const frame = useMemo(() => ({ width, height }), [height, width]);

  useEffect(() => {
    // A page scrolled away before its render finishes drops the result.
    let active = true;
    setPage(null);
    paseoFiles
      ?.renderPdfPage(url, index, Math.round(width * PixelRatio.get()))
      .then((uri) => active && setPage({ source: { uri } }))
      .catch((error: unknown) => active && setPage({ error: errorMessage(error) }));
    return () => {
      active = false;
    };
  }, [index, url, width]);

  let content = null;
  if (page && "source" in page) content = <Image source={page.source} style={frame} />;
  else if (page) content = <Text style={styles.errorText}>{page.error}</Text>;
  return <View style={[styles.page, frame]}>{content}</View>;
}

function pageKey(_: PdfPageSize, index: number): string {
  return String(index);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 },
  list: { gap: PAGE_GAP, paddingVertical: PAGE_GAP },
  page: { backgroundColor: "white" },
  errorText: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.base,
    textAlign: "center",
    padding: theme.spacing[4],
  },
}));
