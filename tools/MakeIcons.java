import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.File;
import javax.imageio.ImageIO;

/** Makes the launcher icons and the web icon from one square source image. */
public class MakeIcons {
    public static void main(String[] args) throws Exception {
        BufferedImage src = ImageIO.read(new File(args[0]));
        String res = "android/app/src/main/res";
        int[][] map = {
            {48, 0}, {72, 1}, {96, 2}, {144, 3}, {192, 4},
        };
        String[] dirs = {"mipmap-mdpi", "mipmap-hdpi", "mipmap-xhdpi", "mipmap-xxhdpi", "mipmap-xxxhdpi"};
        for (int i = 0; i < dirs.length; i++) {
            File dir = new File(res, dirs[i]);
            dir.mkdirs();
            int size = map[i][0];
            ImageIO.write(resize(src, size), "png", new File(dir, "ic_launcher.png"));
            ImageIO.write(resize(src, size), "png", new File(dir, "ic_launcher_round.png"));
        }
        ImageIO.write(resize(src, 192), "png", new File("server/public/icon.png"));
        ImageIO.write(resize(src, 512), "png", new File("server/public/icon-512.png"));
        ImageIO.write(resize(src, 512), "png", new File("logo-512.png"));
        System.out.println("icons written");
    }

    static BufferedImage resize(BufferedImage src, int size) {
        BufferedImage out = new BufferedImage(size, size, BufferedImage.TYPE_INT_ARGB);
        Graphics2D g = out.createGraphics();
        g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
        g.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY);
        g.drawImage(src, 0, 0, size, size, null);
        g.dispose();
        return out;
    }
}
